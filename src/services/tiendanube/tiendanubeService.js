import { TIENDANUBE } from '../../constants/salesChannels'
import salesAccountModel from '../../models/invoicer/SalesAccount'
import invoiceModel from '../../models/invoicer/Invoice'
import userModel from '../../models/User'
import MailService from '../mailingService'
import * as client from './client'
import { getCustomerName, getPaymentIds, isPaid, orderToInvoice } from './orderToInvoice'

const REFUNDED = ['refunded', 'partially_refunded', 'voided']

const mailService = new MailService()

const getDraft = (order, cuit) => ({
    customer: getCustomerName(order),
    total: Number(order.total),
    paymentIds: getPaymentIds(order),
    ...orderToInvoice(order, cuit),
})

// Lo que salesService necesita de cada canal
export const tiendanubeChannel = {
    name: 'Tiendanube',
    // La instalación puede empezar en la tienda de aplicaciones de Tiendanube, que no envía `state`
    requiresState: false,

    isConfigured() {
        const { TIENDANUBE_APP_ID, TIENDANUBE_APP_SECRET, TIENDANUBE_USER_AGENT } = process.env
        return Boolean(TIENDANUBE_APP_ID && TIENDANUBE_APP_SECRET && TIENDANUBE_USER_AGENT)
    },

    getAuthorizationUrl: (state) => client.getAuthorizationUrl(state),
    exchangeCode: ({ code }) => client.exchangeCode(code),
    getAccountName: (store) => client.getStoreName(store),

    // Si falla, la tienda igual queda conectada: al desinstalar la app dejaría de responder y se puede desconectar a mano
    async onConnected(store) {
        const baseUrl = process.env.TIENDANUBE_WEBHOOK_URL
        if (!baseUrl) return
        try {
            await client.registerWebhook(store, 'app/uninstalled', `${baseUrl}/app-uninstalled`)
        } catch (err) {
            console.error(`No se pudo registrar el webhook de la tienda ${store.accountId}: ${err.message}`)
        }
    },

    // Los pedidos ya traen todo lo que lleva la factura, por eso cada venta incluye su borrador
    async getSales(store, since, cuit) {
        const orders = await client.getOrders(store, since)
        return orders.map((order) => ({
            orderId: String(order.id),
            number: order.number,
            createdAt: order.created_at,
            currency: order.currency,
            paid: isPaid(order),
            refunded: REFUNDED.includes(order.payment_status) || order.status === 'cancelled',
            ...getDraft(order, cuit),
        }))
    },

    async getSale(store, orderId, cuit) {
        const order = await client.getOrder(store, orderId)
        return { orderId: String(order.id), number: order.number, paid: isPaid(order), ...getDraft(order, cuit) }
    },
}

// Facturas de un comprador: las de sus ventas y, si la tienda sigue conectada, las que tienen su documento
const getCustomerInvoices = (storeId, store, customer, orders) => {
    const document = String(customer?.identification || '').replace(/\D/g, '')
    return {
        $or: [
            {
                'saleOrder.channel': TIENDANUBE,
                'saleOrder.accountId': String(storeId),
                'saleOrder.orderId': { $in: orders.map(String) },
                ...(store && { cuit: store.cuit }),
            },
            ...(store && document ? [{ cuit: store.cuit, destinataryDocument: document }] : []),
        ],
    }
}

class TiendanubeService {
    // Tiendanube reintenta los avisos por 48 horas: uno viejo puede llegar después de reinstalar la app
    static async removeUninstalledStore(storeId) {
        const store = await salesAccountModel.findOne({ channel: TIENDANUBE, accountId: String(storeId) }).select('+accessToken')
        if (!store || await client.isStillInstalled(store)) return
        await salesAccountModel.deleteOne({ _id: store._id })
    }

    // Las facturas son comprobantes fiscales y se conservan. El correo al que se enviaron no lo es
    static async redactCustomer({ store_id: storeId, customer, orders_to_redact: orders = [] }) {
        const store = await salesAccountModel.findOne({ channel: TIENDANUBE, accountId: String(storeId) })
        await invoiceModel.updateMany(getCustomerInvoices(storeId, store, customer, orders), { $unset: { mailTo: 1 } })
    }

    // El comprador pidió sus datos: lo único que se guarda de él son sus facturas
    static async sendCustomerData({ store_id: storeId, customer, orders_requested: orders = [] }) {
        const store = await salesAccountModel.findOne({ channel: TIENDANUBE, accountId: String(storeId) })
        if (!store) return
        const invoices = await invoiceModel.find(getCustomerInvoices(storeId, store, customer, orders))
        const users = await userModel.find({ organization: store.organization })
        await mailService.sendCustomerData({ to: users.map(({ email }) => email), storeName: store.name, customer, invoices })
    }
}

export default TiendanubeService
