import errors from 'common-errors'
import { ChannelError } from '../sales/channelRequest'
import { getItemsTotal, round } from '../sales/invoiceData'
import { createTokenRefresher } from '../sales/tokens'
import * as client from './client'
import {
    getActiveOrders, getBuyerName, getPaymentIds, getProductsTotal, getSaleId, isMarketplaceOrder, isPaid, isReturned, orderToInvoice,
} from './orderToInvoice'

const withFreshToken = createTokenRefresher({
    channelName: 'Mercado Libre', reconnectMessage: client.RECONNECT_MESSAGE, refreshTokens: client.refreshTokens,
})

const groupBySale = (orders) => {
    const sales = new Map()
    orders.filter(isMarketplaceOrder).forEach((order) => {
        const id = getSaleId(order)
        sales.set(id, [...(sales.get(id) || []), order])
    })
    return [...sales]
}

const getSaleOrders = async (account, saleId) => {
    const pack = await client.getPack(account, saleId)
    const ids = pack?.orders?.length ? pack.orders.map(({ id }) => id) : [saleId]
    const orders = await Promise.all(ids.map((id) => client.getOrder(account, id)))
    // Una orden de un carrito no se factura suelta: se facturaría dos veces
    const isValid = orders.every((order) => String(order.seller?.id) === account.accountId && getSaleId(order) === saleId)
    if (!isValid) throw new errors.NotFoundError('La venta no existe en esta cuenta')
    return { pack, orders }
}

const getShippingCost = async (account, pack, orders) => {
    // Un carrito suele tener un solo envío, pero se puede dividir
    const ids = new Set([pack?.shipment?.id, ...orders.map(({ shipping }) => shipping?.id)].filter(Boolean).map(String))
    const costs = await Promise.all([...ids].map((id) => client.getShippingCost(account, id)))
    return costs.includes(undefined) ? undefined : round(costs.reduce((total, cost) => total + cost, 0))
}

// Lo que salesService necesita de cada canal
export const mercadolibreChannel = {
    name: 'Mercado Libre',
    requiresState: true,

    isConfigured() {
        const { MERCADOLIBRE_APP_ID, MERCADOLIBRE_APP_SECRET, MERCADOLIBRE_REDIRECT_URI } = process.env
        return Boolean(MERCADOLIBRE_APP_ID && MERCADOLIBRE_APP_SECRET && MERCADOLIBRE_REDIRECT_URI)
    },

    getAuthorizationUrl: client.getAuthorizationUrl,
    exchangeCode: client.exchangeCode,
    getAccountName: client.getNickname,

    // Los datos fiscales y el envío se piden venta por venta, en getSale. Pedirlos para todas tardaría demasiado
    async getSales(account, since) {
        const orders = await client.getOrders(await withFreshToken(account), since)
        return groupBySale(orders).map(([orderId, saleOrders]) => ({
            orderId,
            number: Number(orderId),
            createdAt: saleOrders.map(({ date_created: date }) => date).sort((prev, next) => new Date(prev) - new Date(next))[0],
            customer: getBuyerName(saleOrders[0]),
            total: getProductsTotal(saleOrders),
            currency: saleOrders[0].currency_id,
            paid: isPaid(saleOrders),
            refunded: isReturned(saleOrders),
            paymentIds: getPaymentIds(saleOrders),
        }))
    },

    async getSale(savedAccount, orderId, cuit) {
        if (!/^\d+$/.test(orderId)) throw new ChannelError('El número de la venta no es válido.', 400)
        const account = await withFreshToken(savedAccount)
        const { pack, orders } = await getSaleOrders(account, orderId)
        const [order] = getActiveOrders(orders)
        const billingInfoId = (order || orders[0]).buyer?.billing_info?.id
        const [billingInfo, shippingCost, hasFiscalDocument] = await Promise.all([
            billingInfoId ? client.getBillingInfo(account, billingInfoId) : undefined,
            getShippingCost(account, pack, orders),
            client.hasFiscalDocument(account, orderId),
        ])
        const { invoiceData, missing } = orderToInvoice({ orders, billingInfo, shippingCost, hasFiscalDocument }, cuit)
        return {
            orderId,
            number: Number(orderId),
            paid: isPaid(orders),
            paymentIds: getPaymentIds(orders),
            customer: invoiceData.destinatary || getBuyerName(orders[0]),
            total: getItemsTotal(invoiceData.items),
            invoiceData,
            missing,
        }
    },
}
