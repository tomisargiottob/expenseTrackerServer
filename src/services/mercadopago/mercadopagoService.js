import errors from 'common-errors'
import { ChannelError } from '../sales/channelRequest'
import { createTokenRefresher } from '../sales/tokens'
import * as client from './client'
import { isInvoiceable, isPaid, isReturned, isTransfer, paymentToInvoice, TRANSFER_REVIEW } from './paymentToInvoice'

const withFreshToken = createTokenRefresher({
    channelName: 'Mercado Pago', reconnectMessage: client.RECONNECT_MESSAGE, refreshTokens: client.refreshTokens,
})

const getDraft = (payment, cuit) => ({
    orderId: String(payment.id),
    number: Number(payment.id),
    paid: isPaid(payment),
    paymentIds: [String(payment.id)],
    ...paymentToInvoice(payment, cuit),
})

// Lo que salesService necesita de cada canal
export const mercadopagoChannel = {
    name: 'Mercado Pago',
    requiresState: true,
    // Un cobro puede ser el de una venta de otro canal: salesService no lo muestra dos veces
    onlyPayments: true,
    supportsTransfers: true,

    isConfigured() {
        const { MERCADOPAGO_APP_ID, MERCADOPAGO_APP_SECRET, MERCADOPAGO_REDIRECT_URI } = process.env
        return Boolean(MERCADOPAGO_APP_ID && MERCADOPAGO_APP_SECRET && MERCADOPAGO_REDIRECT_URI)
    },

    getAuthorizationUrl: client.getAuthorizationUrl,
    exchangeCode: client.exchangeCode,
    getAccountName: client.getAccountName,

    // Los cobros ya traen todo lo que lleva la factura, por eso cada venta incluye su borrador
    async getSales(account, since, cuit) {
        const payments = await client.getPayments(await withFreshToken(account), since)
        return payments.filter((payment) => isInvoiceable(payment, account)).map((payment) => ({
            createdAt: payment.date_approved || payment.date_created,
            currency: payment.currency_id,
            refunded: isReturned(payment),
            // No se elige junto con las demás: hay que marcarla a mano
            review: isTransfer(payment) ? TRANSFER_REVIEW : undefined,
            ...getDraft(payment, cuit),
        }))
    },

    async getSale(account, orderId, cuit) {
        if (!/^\d+$/.test(orderId)) throw new ChannelError('El número del cobro no es válido.', 400)
        const payment = await client.getPayment(await withFreshToken(account), orderId)
        if (!isInvoiceable(payment, account)) throw new errors.NotFoundError('El cobro no existe en esta cuenta')
        return getDraft(payment, cuit)
    },
}
