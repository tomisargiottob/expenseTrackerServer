import { FINAL_CONSUMER, FINAL_CONSUMER_RECIPIENT, IDENTIFICATION_AMOUNT } from '../../constants/AFIP'
import { CUIT, DNI, getDniFromCuil, getDocumentType, getItemsTotal, round } from '../sales/invoiceData'

// QR, Point, links de pago y suscripciones. Lo que no está acá (préstamos, inversiones, cambio de moneda) no es una venta
const SALE_OPERATIONS = ['regular_payment', 'pos_payment', 'recurring_payment']
const DEFAULT_DESCRIPTION = 'Venta'

export const TRANSFER_REVIEW = 'Es una transferencia: confirmá que sea una venta'

const isRefundedInPart = ({ transaction_amount_refunded: refunded }) => Number(refunded) > 0

// Entre cuentas de Mercado Pago, o desde un banco. account_fund también es cargar saldo por otros medios
export const isTransfer = ({ operation_type: operation, payment_type_id: type }) =>
    operation === 'money_transfer' || (operation === 'account_fund' && type === 'bank_transfer')

// Las ventas de Mercado Libre se facturan desde su canal, que trae los productos y el envío
const isMarketplaceSale = ({ order }) => order?.type === 'mercadolibre'

// Lo que la cuenta cobró. Los pagos que hizo a otros quedan afuera
export const isInvoiceable = (payment, { accountId, includeTransfers }) =>
    String(payment.collector_id) === accountId
    && !isMarketplaceSale(payment)
    && (SALE_OPERATIONS.includes(payment.operation_type) || Boolean(includeTransfers && isTransfer(payment)))

export const isPaid = ({ status }) => status === 'approved'
export const isReturned = (payment) => !isPaid(payment) || isRefundedInPart(payment)

const getPayer = ({ payer, collector_id: collectorId }) => {
    // En una transferencia desde un banco figura como pagador el que cobra: usar sus datos sería facturarse a sí mismo
    if (!payer || String(payer.id) === String(collectorId)) return {}
    const { first_name: name, last_name: lastName, identification } = payer
    const document = String(identification?.number || '').replace(/\D/g, '')
    const isCuil = identification?.type?.toUpperCase() === 'CUIL' && getDocumentType(document) === CUIT
    const number = isCuil ? getDniFromCuil(document) : document
    return { name: [name, lastName].filter(Boolean).join(' ').trim(), document: number, documentType: getDocumentType(number) }
}

const getRecipient = (payment, total) => {
    const { name = '', document, documentType } = getPayer(payment)
    const isIdentified = Boolean(name && documentType)
    // Sin nombre y documento no se lo puede identificar, y por debajo de este importe no hace falta
    if (!isIdentified && total < IDENTIFICATION_AMOUNT) return { ...FINAL_CONSUMER_RECIPIENT }
    return {
        destinatary: name,
        destinataryDocumentType: documentType || '',
        destinataryDocument: documentType ? document : '',
        // Con un CUIT no se puede adivinar
        destinataryVatCondition: documentType === DNI ? FINAL_CONSUMER : undefined,
    }
}

const getInvoiceType = ({ destinataryDocumentType }, cuit) => {
    if (cuit.registerType === 'MONOTRIBUTO') return 'C'
    return destinataryDocumentType === CUIT ? 'A' : 'B'
}

export const getCustomerName = (payment) => getPayer(payment).name || FINAL_CONSUMER_RECIPIENT.destinatary

// Arma la factura de un cobro. En `missing` queda lo que tiene que resolver el usuario antes de emitirla.
// El importe es el que pagó el comprador: los cargos de Mercado Pago no se descuentan, los factura Mercado Pago
export const paymentToInvoice = (payment, cuit) => {
    const missing = []
    const iva = cuit.vat ?? 21
    const amount = round(Number(payment.transaction_amount) || 0)
    const shipping = round(Number(payment.shipping_amount) || 0)
    const description = (!isTransfer(payment) && payment.description?.trim()) || DEFAULT_DESCRIPTION
    const items = [
        { description, units: 1, unitValue: amount, iva },
        ...(shipping > 0 ? [{ description: 'Envío', units: 1, unitValue: shipping, iva }] : []),
    ]
    const total = getItemsTotal(items)
    const recipient = getRecipient(payment, total)

    if (!recipient.destinatary || !recipient.destinataryDocumentType) {
        missing.push('Por el importe, ARCA pide el nombre y el documento del comprador')
    } else if (!recipient.destinataryVatCondition) missing.push('Falta la condición frente al IVA del comprador')
    if (payment.currency_id !== 'ARS') missing.push('El cobro no está en pesos argentinos')
    if (!(amount > 0)) missing.push('El cobro no tiene un importe para facturar')
    if (isRefundedInPart(payment)) missing.push('El cobro tiene una devolución parcial: revisá el importe')
    if (Number(payment.coupon_amount) > 0) missing.push('El cobro tiene un cupón de descuento: revisá el importe')
    if (shipping > 0) missing.push('El cobro incluye un envío: revisá el importe')

    return {
        customer: recipient.destinatary || getCustomerName(payment),
        total,
        missing,
        invoiceData: { invoiceType: getInvoiceType(recipient, cuit), ...recipient, destinataryAddress: '', items },
    }
}
