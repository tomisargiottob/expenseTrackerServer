import errors from 'common-errors'
import jwt from 'jsonwebtoken'
import tiendanubeStoreModel from '../../models/invoicer/TiendanubeStore'
import invoiceModel from '../../models/invoicer/Invoice'
import userModel from '../../models/User'
import AFIPService from '../AFIPService'
import CuitService from '../cuitService'
import MailService from '../mailingService'
import { toArgentineDay } from '../../utils/dates'
import * as client from './client'
import { getCustomerName, isPaid, orderToInvoice } from './orderToInvoice'

const STATE_PURPOSE = 'tiendanube'
const DAY = 24 * 60 * 60 * 1000
const REFUNDED = ['refunded', 'partially_refunded', 'voided']

export const SALE_STATUS = {
    NOT_INVOICED: 'NOT_INVOICED',
    INVOICED: 'INVOICED',
    REJECTED: 'REJECTED',
    PENDING: 'PENDING',
    OTHER_CUIT: 'OTHER_CUIT',
}

const afipService = new AFIPService()
const mailService = new MailService()

const assertConfigured = () => {
    const { TIENDANUBE_APP_ID, TIENDANUBE_APP_SECRET, TIENDANUBE_USER_AGENT } = process.env
    if (!TIENDANUBE_APP_ID || !TIENDANUBE_APP_SECRET || !TIENDANUBE_USER_AGENT) {
        throw new client.TiendanubeError('La conexión con Tiendanube no está disponible por el momento.', 503)
    }
}

const getSaleStatus = (invoice, cuitId) => {
    if (!invoice) return SALE_STATUS.NOT_INVOICED
    // Rechazada: la venta quedó libre para volver a facturarla
    if (!invoice.saleKey) return SALE_STATUS.REJECTED
    if (String(invoice.cuit) !== String(cuitId)) return SALE_STATUS.OTHER_CUIT
    return invoice.status === 'PROCESSED' ? SALE_STATUS.INVOICED : SALE_STATUS.PENDING
}

class TiendanubeService {
    static async getAuthorizationUrl(cuitId, user) {
        assertConfigured()
        await CuitService.one(user.organization, cuitId)
        // Sin `user` en el contenido, este token no sirve para iniciar sesión
        const state = jwt.sign(
            { purpose: STATE_PURPOSE, cuit: cuitId, organization: user.organization, userId: String(user._id) },
            process.env.JWT_SECRET_KEY,
            { expiresIn: '10m' },
        )
        return client.getAuthorizationUrl(state)
    }

    static verifyState(state, cuitId, user) {
        let data
        try {
            data = jwt.verify(state, process.env.JWT_SECRET_KEY)
        } catch (err) {
            throw new errors.ValidationError('El pedido de conexión venció. Volvé a conectar la tienda.')
        }
        const isValid = data.purpose === STATE_PURPOSE && data.cuit === String(cuitId)
            && data.organization === user.organization && data.userId === String(user._id)
        if (!isValid) throw new errors.ValidationError('El pedido de conexión no es válido. Volvé a conectar la tienda.')
    }

    // Sin `state`, la instalación empezó en Tiendanube y el usuario eligió el CUIT en la pantalla de conexión
    static async connect(cuitId, user, { code, state }) {
        assertConfigured()
        await CuitService.one(user.organization, cuitId)
        if (state) this.verifyState(state, cuitId, user)
        if (!code) throw new errors.ValidationError('Falta el permiso de Tiendanube. Volvé a conectar la tienda.')

        const store = await client.exchangeCode(code)
        const existing = await tiendanubeStoreModel.findOne({ storeId: store.storeId })
        if (existing && String(existing.cuit) !== String(cuitId)) {
            // Al dar un token nuevo, Tiendanube anula el anterior: se guarda para no cortar la conexión que ya existía
            await tiendanubeStoreModel.updateOne({ storeId: store.storeId }, { accessToken: store.accessToken })
            throw new errors.ValidationError('La tienda ya está conectada a otro CUIT. Desconectala desde ese CUIT o desinstalá la aplicación en Tiendanube.')
        }
        const name = await client.getStoreName(store)
        await tiendanubeStoreModel.updateOne(
            { storeId: store.storeId, cuit: cuitId, organization: user.organization },
            { accessToken: store.accessToken, name },
            { upsert: true },
        )
        await this.registerUninstallWebhook(store)
        return { storeId: store.storeId, name }
    }

    // Si falla, la tienda igual queda conectada: al desinstalar la app dejaría de responder y se puede desconectar a mano
    static async registerUninstallWebhook(store) {
        const baseUrl = process.env.TIENDANUBE_WEBHOOK_URL
        if (!baseUrl) return
        try {
            await client.registerWebhook(store, 'app/uninstalled', `${baseUrl}/app-uninstalled`)
        } catch (err) {
            console.error(`No se pudo registrar el webhook de la tienda ${store.storeId}: ${err.message}`)
        }
    }

    static async disconnect(cuitId, organization, storeId) {
        await CuitService.one(organization, cuitId)
        const { deletedCount } = await tiendanubeStoreModel.deleteOne({ storeId: String(storeId), cuit: cuitId })
        if (!deletedCount) throw new errors.NotFoundError('La tienda no está conectada a este CUIT')
    }

    static async listSales(cuitId, organization, days) {
        const cuit = await CuitService.one(organization, cuitId)
        const stores = await tiendanubeStoreModel.find({ cuit: cuitId }).select('+accessToken')
        const since = new Date(Date.now() - days * DAY)
        const storeErrors = []

        const salesByStore = await Promise.all(stores.map(async (store) => {
            try {
                return await this.listStoreSales(store, cuit, cuitId, since)
            } catch (err) {
                // Una tienda con problemas no impide ver las ventas de las otras
                if (!(err instanceof client.TiendanubeError)) throw err
                storeErrors.push(`${store.name}: ${err.message}`)
                return []
            }
        }))

        return {
            stores: stores.map(({ storeId, name }) => ({ storeId, name })),
            sales: salesByStore.flat().sort((prev, next) => new Date(next.createdAt) - new Date(prev.createdAt)),
            errors: storeErrors,
        }
    }

    static async listStoreSales(store, cuit, cuitId, since) {
        const orders = await client.getOrders(store, since)
        const invoices = await invoiceModel.find({
            'tiendanubeOrder.storeId': store.storeId,
            'tiendanubeOrder.orderId': { $in: orders.map(({ id }) => String(id)) },
        }).sort({ createdAt: 1 })

        // Vale la factura vigente. Si no hay, la última rechazada
        const invoiceByOrder = new Map()
        invoices.forEach((invoice) => {
            const { orderId } = invoice.tiendanubeOrder
            const isOwn = String(invoice.cuit) === String(cuitId)
            if (invoice.saleKey || (isOwn && !invoiceByOrder.get(orderId)?.saleKey)) invoiceByOrder.set(orderId, invoice)
        })

        return orders
            .map((order) => ({ order, invoice: invoiceByOrder.get(String(order.id)) }))
            .filter(({ order, invoice }) => isPaid(order) || invoice?.saleKey)
            .map(({ order, invoice }) => {
                const status = getSaleStatus(invoice, cuitId)
                const { invoiceData, missing } = orderToInvoice(order, cuit)
                return {
                    storeId: store.storeId,
                    storeName: store.name,
                    orderId: String(order.id),
                    number: order.number,
                    createdAt: order.created_at,
                    date: toArgentineDay(order.created_at),
                    customer: getCustomerName(order),
                    total: Number(order.total),
                    currency: order.currency,
                    status,
                    refunded: status === SALE_STATUS.INVOICED && (REFUNDED.includes(order.payment_status) || order.status === 'cancelled'),
                    missing,
                    invoiceData,
                    // Los datos de una factura de otro CUIT no se muestran
                    invoice: invoice && status !== SALE_STATUS.OTHER_CUIT ? invoice.toJSON() : undefined,
                }
            })
    }

    static async invoiceSale(cuitId, organization, storeId, orderId) {
        const cuit = await CuitService.one(organization, cuitId)
        const store = await tiendanubeStoreModel.findOne({ storeId: String(storeId), cuit: cuitId }).select('+accessToken')
        if (!store) throw new errors.NotFoundError('La tienda no está conectada a este CUIT')

        const order = await client.getOrder(store, orderId)
        if (!isPaid(order)) throw new errors.ValidationError('La venta ya no figura como pagada en Tiendanube')
        const { invoiceData, missing } = orderToInvoice(order, cuit)
        if (missing.length) throw new errors.ValidationError(`${missing.join('. ')}. Facturala por separado para completarla`)

        const number = await afipService.getNextInvoiceNumber(cuitId, organization, invoiceData.invoiceType)
        await afipService.createAFIPInvoice(cuitId, organization, {
            ...invoiceData,
            number,
            date: new Date(),
            status: 'PENDING',
            version: 'v2',
            tiendanubeOrder: { storeId: store.storeId, orderId: String(order.id), number: order.number },
        })
    }

    // Tiendanube reintenta los avisos por 48 horas: uno viejo puede llegar después de reinstalar la app
    static async removeUninstalledStore(storeId) {
        const store = await tiendanubeStoreModel.findOne({ storeId: String(storeId) }).select('+accessToken')
        if (!store || await client.isStillInstalled(store)) return
        await tiendanubeStoreModel.deleteOne({ _id: store._id })
    }

    // El comprador pidió sus datos: lo único que se guarda de él son sus facturas
    static async sendCustomerData({ store_id: storeId, customer, orders_requested: orders = [] }) {
        const store = await tiendanubeStoreModel.findOne({ storeId: String(storeId) })
        if (!store) return
        const document = String(customer?.identification || '').replace(/\D/g, '')
        const invoices = await invoiceModel.find({
            cuit: store.cuit,
            $or: [
                { 'tiendanubeOrder.storeId': store.storeId, 'tiendanubeOrder.orderId': { $in: orders.map(String) } },
                ...(document ? [{ destinataryDocument: document }] : []),
            ],
        })
        const users = await userModel.find({ organization: store.organization })
        await mailService.sendCustomerData({ to: users.map(({ email }) => email), storeName: store.name, customer, invoices })
    }
}

export default TiendanubeService
