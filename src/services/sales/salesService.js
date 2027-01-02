import { randomBytes } from 'crypto'
import errors from 'common-errors'
import jwt from 'jsonwebtoken'
import { MERCADOLIBRE, MERCADOPAGO, TIENDANUBE } from '../../constants/salesChannels'
import salesAccountModel from '../../models/invoicer/SalesAccount'
import invoiceModel from '../../models/invoicer/Invoice'
import AFIPService from '../AFIPService'
import CreditNoteService from '../creditNoteService'
import CuitService from '../cuitService'
import { tiendanubeChannel } from '../tiendanube/tiendanubeService'
import { mercadolibreChannel } from '../mercadolibre/mercadolibreService'
import { mercadopagoChannel } from '../mercadopago/mercadopagoService'
import { mapWithLimit } from '../../utils/concurrency'
import { withCuitLock } from '../../utils/keyedLock'
import { toArgentineDay } from '../../utils/dates'
import { getPaymentKey } from '../../utils/paymentKeys'
import { ChannelError } from './channelRequest'
import { getItemsTotal } from './invoiceData'

const STATE_PURPOSE = 'sales-channel'
const DAY = 24 * 60 * 60 * 1000
// Una venta se puede pagar días después: para reconocer su cobro se leen también las anteriores al período
const PAYMENT_DELAY = 30 * DAY
const PARALLEL_DRAFTS = 5
const TOKENS = '+accessToken +refreshToken'
const NOT_CONNECTED = 'La cuenta no está conectada a este CUIT'

export const SALE_STATUS = {
    NOT_INVOICED: 'NOT_INVOICED',
    INVOICED: 'INVOICED',
    REJECTED: 'REJECTED',
    PENDING: 'PENDING',
    OTHER_CUIT: 'OTHER_CUIT',
}

const channels = new Map([
    [TIENDANUBE, tiendanubeChannel],
    [MERCADOLIBRE, mercadolibreChannel],
    [MERCADOPAGO, mercadopagoChannel],
])

const afipService = new AFIPService()

const getChannel = (id) => {
    const channel = channels.get(id)
    if (!channel) throw new errors.NotFoundError('El canal de venta no existe')
    return channel
}

const getConfiguredChannel = (id) => {
    const channel = getChannel(id)
    if (!channel.isConfigured()) {
        throw new ChannelError(`La conexión con ${channel.name} no está disponible por el momento.`, 503)
    }
    return channel
}

const getSaleStatus = (invoice, cuitId) => {
    if (!invoice) return SALE_STATUS.NOT_INVOICED
    // Rechazada: la venta quedó libre para volver a facturarla
    if (!invoice.saleKey) return SALE_STATUS.REJECTED
    if (String(invoice.cuit) !== String(cuitId)) return SALE_STATUS.OTHER_CUIT
    return invoice.status === 'PROCESSED' ? SALE_STATUS.INVOICED : SALE_STATUS.PENDING
}

const isOnlyPayments = ({ channel }) => Boolean(getChannel(channel).onlyPayments)

class SalesService {
    static getChannelName(channelId) {
        return getChannel(channelId).name
    }

    static async getIntegrations(cuitId, organization) {
        await CuitService.one(organization, cuitId)
        const accounts = await salesAccountModel.find({ cuit: cuitId })
        return {
            channels: [...channels].map(([id, channel]) => ({
                channel: id,
                available: channel.isConfigured(),
                accounts: accounts
                    .filter((account) => account.channel === id)
                    .map(({ accountId, name, includeTransfers }) => ({
                        channel: id, accountId, name, ...(channel.supportsTransfers && { includeTransfers: Boolean(includeTransfers) }),
                    })),
            })),
        }
    }

    static async getAuthorizationUrl(channelId, cuitId, user) {
        const channel = getConfiguredChannel(channelId)
        await CuitService.one(user.organization, cuitId)
        const nonce = randomBytes(16).toString('hex')
        // Sin `user` en el contenido, este token no sirve para iniciar sesión
        const state = jwt.sign(
            {
                purpose: STATE_PURPOSE, channel: channelId, nonce,
                cuit: cuitId, organization: user.organization, userId: String(user._id),
            },
            process.env.JWT_SECRET_KEY,
            { expiresIn: '10m' },
        )
        return channel.getAuthorizationUrl(state, nonce)
    }

    static verifyState(state, channelId, cuitId, user) {
        let data
        try {
            data = jwt.verify(state, process.env.JWT_SECRET_KEY)
        } catch (err) {
            throw new errors.ValidationError('El pedido de conexión venció. Volvé a conectar la cuenta.')
        }
        const isValid = data.purpose === STATE_PURPOSE && data.channel === channelId && data.cuit === String(cuitId)
            && data.organization === user.organization && data.userId === String(user._id)
        if (!isValid) throw new errors.ValidationError('El pedido de conexión no es válido. Volvé a conectar la cuenta.')
        return data
    }

    // Sin `state`, la instalación empezó en el canal y el usuario eligió el CUIT en la pantalla de conexión
    static async connect(channelId, cuitId, user, { code, state }) {
        const channel = getConfiguredChannel(channelId)
        await CuitService.one(user.organization, cuitId)
        if (!state && channel.requiresState) {
            throw new errors.ValidationError('El pedido de conexión no es válido. Volvé a conectar la cuenta.')
        }
        const { nonce } = state ? this.verifyState(state, channelId, cuitId, user) : {}
        if (!code) throw new errors.ValidationError(`Falta el permiso de ${channel.name}. Volvé a conectar la cuenta.`)

        const { accountId, ...tokens } = await channel.exchangeCode({ code, nonce })
        const existing = await salesAccountModel.findOne({ channel: channelId, accountId })
        if (existing && String(existing.cuit) !== String(cuitId)) {
            // Un token nuevo anula el anterior: se guarda para no cortar la conexión que ya existía
            await salesAccountModel.updateOne({ channel: channelId, accountId }, tokens)
            throw new errors.ValidationError(`La cuenta ya está conectada a otro CUIT. Desconectala desde ese CUIT o quitá la aplicación en ${channel.name}.`)
        }
        const account = { accountId, ...tokens }
        const name = await channel.getAccountName(account)
        await salesAccountModel.updateOne(
            { channel: channelId, accountId, cuit: cuitId, organization: user.organization },
            { ...tokens, name },
            { upsert: true },
        )
        await channel.onConnected?.(account)
        return { channel: channelId, accountId, name }
    }

    static async updateAccount(channelId, cuitId, organization, accountId, { includeTransfers } = {}) {
        const channel = getChannel(channelId)
        await CuitService.one(organization, cuitId)
        if (!channel.supportsTransfers || typeof includeTransfers !== 'boolean') {
            throw new errors.ValidationError('El cambio no es válido')
        }
        const { matchedCount } = await salesAccountModel.updateOne(
            { channel: channelId, accountId: String(accountId), cuit: cuitId },
            { includeTransfers },
        )
        if (!matchedCount) throw new errors.NotFoundError(NOT_CONNECTED)
    }

    // Funciona aunque el canal no esté configurado
    static async disconnect(channelId, cuitId, organization, accountId) {
        await CuitService.one(organization, cuitId)
        const { deletedCount } = await salesAccountModel.deleteOne({
            channel: String(channelId), accountId: String(accountId), cuit: cuitId,
        })
        if (!deletedCount) throw new errors.NotFoundError(NOT_CONNECTED)
    }

    static async listSales(cuitId, organization, days) {
        const cuit = await CuitService.one(organization, cuitId)
        const accounts = await salesAccountModel.find({ cuit: cuitId }).select(TOKENS)
        const since = new Date(Date.now() - days * DAY)
        const accountErrors = []
        const hasPayments = accounts.some(isOnlyPayments)
        const uncheckedAccounts = []

        const salesByAccount = await Promise.all(accounts.map(async (account) => {
            const isOrders = !isOnlyPayments(account)
            try {
                const from = hasPayments && isOrders ? new Date(since - PAYMENT_DELAY) : since
                return { isOrders, sales: await getConfiguredChannel(account.channel).getSales(account, from, cuit), account }
            } catch (err) {
                // Una cuenta con problemas no impide ver las ventas de las otras
                if (!(err instanceof ChannelError)) throw err
                accountErrors.push(`${account.name}: ${err.message}`)
                if (isOrders) uncheckedAccounts.push(account.name)
                return { isOrders, sales: [], account }
            }
        }))

        // El cobro de una venta de otra cuenta no se muestra: la venta tiene los productos y el comprador
        const orderPayments = new Set(salesByAccount.filter(({ isOrders }) => isOrders)
            .flatMap(({ sales }) => sales).flatMap(({ paymentIds = [] }) => paymentIds))
        const review = uncheckedAccounts.length
            ? `No pudimos comprobar si es el cobro de una venta de ${uncheckedAccounts.join(' o ')}` : undefined
        const visibleSales = await Promise.all(salesByAccount.map(({ isOrders, sales, account }) => {
            const visible = isOrders
                ? sales.filter(({ createdAt }) => !hasPayments || new Date(createdAt) >= since)
                : sales
                    .filter(({ paymentIds }) => !paymentIds.some((id) => orderPayments.has(id)))
                    .map((sale) => ({ ...sale, review: [sale.review, review].filter(Boolean).join('. ') || undefined }))
            return this.addInvoices(visible, account, cuitId, organization)
        }))

        const allSales = visibleSales.flat()
        const invoices = await CreditNoteService.withCredits(cuit, allSales.map(({ invoice }) => invoice).filter(Boolean))
        const invoicesById = new Map(invoices.map((invoice) => [String(invoice._id), invoice]))

        return {
            accounts: accounts.map(({ channel, accountId, name }) => ({ channel, accountId, name })),
            sales: allSales.map((sale) => (sale.invoice ? { ...sale, invoice: invoicesById.get(String(sale.invoice._id)) } : sale)).sort((prev, next) => new Date(next.createdAt) - new Date(prev.createdAt)),
            errors: accountErrors,
        }
    }

    // Agrega a cada venta de una cuenta el estado de su factura
    static async addInvoices(sales, account, cuitId, organization) {
        const { channel, accountId, name } = account
        const orderByPayment = new Map(sales.flatMap(({ orderId, paymentIds = [] }) =>
            paymentIds.map((id) => [getPaymentKey(organization, id), orderId])))
        const invoices = await invoiceModel.find({
            $or: [
                {
                    'saleOrder.channel': channel,
                    'saleOrder.accountId': accountId,
                    'saleOrder.orderId': { $in: sales.map(({ orderId }) => orderId) },
                },
                // El mismo cobro, facturado desde otro canal
                { paymentKeys: { $in: [...orderByPayment.keys()] } },
            ],
        }).sort({ createdAt: 1 })

        const isFromAccount = ({ saleOrder }) => saleOrder?.channel === channel && saleOrder.accountId === accountId
        const getOrderIds = (invoice) => (isFromAccount(invoice)
            ? [invoice.saleOrder.orderId]
            : (invoice.paymentKeys || []).map((key) => orderByPayment.get(key)).filter(Boolean))

        // Vale la factura vigente. Si no hay, la última rechazada
        const invoiceByOrder = new Map()
        invoices.forEach((invoice) => {
            const isOwn = String(invoice.cuit) === String(cuitId)
            getOrderIds(invoice).forEach((orderId) => {
                if (invoice.saleKey || (isOwn && !invoiceByOrder.get(orderId)?.saleKey)) invoiceByOrder.set(orderId, invoice)
            })
        })

        return sales
            .map((sale) => ({ sale, invoice: invoiceByOrder.get(sale.orderId) }))
            .filter(({ sale, invoice }) => sale.paid || invoice?.saleKey)
            // Un cobro ya facturado como venta de otro canal
            .filter(({ invoice }) => !isOnlyPayments(account) || !invoice || isFromAccount(invoice))
            .map(({ sale, invoice }) => {
                const status = getSaleStatus(invoice, cuitId)
                // Sin borrador, a la venta le falta el envío y el nombre fiscal del comprador. La factura los tiene
                const isFromInvoice = !sale.invoiceData && [SALE_STATUS.INVOICED, SALE_STATUS.PENDING].includes(status)
                return {
                    ...sale,
                    channel,
                    accountId,
                    accountName: name,
                    date: toArgentineDay(sale.createdAt),
                    customer: isFromInvoice ? invoice.destinatary : sale.customer,
                    total: isFromInvoice ? getItemsTotal(invoice.items) : sale.total,
                    status,
                    refunded: status === SALE_STATUS.INVOICED && sale.refunded,
                    // Los datos de una factura de otro CUIT no se muestran
                    invoice: invoice && status !== SALE_STATUS.OTHER_CUIT ? invoice.toJSON() : undefined,
                }
            })
    }

    // Completa las ventas que el canal lista sin los datos de la factura
    static async getDrafts(cuitId, organization, sales) {
        const cuit = await CuitService.one(organization, cuitId)
        const accounts = await salesAccountModel.find({ cuit: cuitId }).select(TOKENS)
        const drafts = await mapWithLimit(sales, PARALLEL_DRAFTS, async ({ channel, accountId, orderId }) => {
            const key = { channel, accountId, orderId }
            const account = accounts.find((item) => item.channel === channel && item.accountId === accountId)
            if (!account) return { ...key, error: NOT_CONNECTED }
            try {
                const { paid, customer, total, missing, invoiceData } = await getConfiguredChannel(channel).getSale(account, orderId, cuit)
                return {
                    ...key, customer, total, invoiceData,
                    missing: paid ? missing : ['La venta ya no figura como pagada', ...missing],
                }
            } catch (err) {
                if (err instanceof errors.NotFoundError) return { ...key, error: err.entity_name }
                if (!(err instanceof ChannelError)) throw err
                return { ...key, error: err.message }
            }
        })
        return { drafts }
    }

    // Vuelve a leer la venta: pudo cambiar desde que se mostró
    static async getSaleInvoiceData(cuitId, organization, { channel: channelId, accountId, orderId }) {
        const channel = getConfiguredChannel(channelId)
        const cuit = await CuitService.one(organization, cuitId)
        const account = await salesAccountModel
            .findOne({ channel: channelId, accountId: String(accountId), cuit: cuitId })
            .select(TOKENS)
        if (!account) throw new errors.NotFoundError(NOT_CONNECTED)

        const sale = await channel.getSale(account, orderId, cuit)
        if (!sale.paid) throw new errors.ValidationError(`La venta ya no figura como pagada en ${channel.name}`)
        const { invoiceData, missing } = sale
        if (missing.length) throw new errors.ValidationError(`${missing.join('. ')}. Facturala por separado para completarla`)

        return {
            ...invoiceData,
            saleOrder: {
                channel: channelId, accountId: account.accountId, orderId: sale.orderId, number: sale.number, paymentIds: sale.paymentIds,
            },
        }
    }

    static async invoiceSale(cuitId, organization, sale) {
        const invoiceData = await this.getSaleInvoiceData(cuitId, organization, sale)
        await withCuitLock(cuitId, async () => {
            const number = await afipService.getNextInvoiceNumber(cuitId, organization, invoiceData.invoiceType)
            await afipService.createAFIPInvoice(cuitId, organization, {
                ...invoiceData, number, date: new Date(), status: 'PENDING', version: 'v2',
            })
        })
    }
}

export default SalesService
