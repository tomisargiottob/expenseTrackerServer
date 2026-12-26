import { FINAL_CONSUMER } from '../../constants/AFIP'
import { CUIT, DNI, getDniFromCuil, getDocumentType, getItemsTotal, round } from '../sales/invoiceData'

const REGISTERED = 1
const MONOTRIBUTO = 6
const EXEMPT = 4

// Descripciones que informa Mercado Libre en taxpayer_type. Las que no están se completan a mano
const vatConditions = {
    'consumidor final': FINAL_CONSUMER,
    'iva responsable inscripto': REGISTERED,
    'responsable inscripto': REGISTERED,
    monotributo: MONOTRIBUTO,
    'responsable monotributo': MONOTRIBUTO,
    'iva exento': EXEMPT,
    exento: EXEMPT,
}

const PAID_STATUS = ['paid', 'partially_refunded']
const DISPUTED_PAYMENTS = ['in_mediation', 'charged_back']
// Ventas de Mercado Pago, que no salen de una publicación
const EXCLUDED_CHANNELS = ['proximity', 'mp-channel']
const SPECIAL_FLOWS = ['cbt', 'reservation', 'contract', 'subscription']

const hasFlow = (order, flows) => (order.context?.flows || []).some((flow) => flows.includes(flow))

export const isMarketplaceOrder = (order) => !EXCLUDED_CHANNELS.includes(order.context?.channel)

// Los productos de un carrito llegan como órdenes separadas, con el mismo pack_id
export const getSaleId = (order) => String(order.pack_id ?? order.id)

const isRefunded = ({ payments = [] }) =>
    payments.some(({ status }) => status === 'refunded') && !payments.some(({ status }) => status === 'approved')
const isDisputed = ({ payments = [] }) => payments.some(({ status }) => DISPUTED_PAYMENTS.includes(status))
const isCancelled = (order) => ['cancelled', 'invalidated'].includes(order.status) || isRefunded(order)
const hasPartialRefund = (order) => order.status === 'partially_refunded'
    || (order.payments || []).some(({ transaction_amount_refunded: refunded }) => refunded > 0)
const hasCoupon = (order) => order.coupon?.amount > 0
    || (order.payments || []).some(({ status, coupon_amount: amount }) => status === 'approved' && amount > 0)

// Las órdenes que se facturan: en un carrito se puede cancelar solo una parte
export const getActiveOrders = (orders) => orders.filter((order) => !isCancelled(order))

export const isPaid = (orders) => {
    const active = getActiveOrders(orders)
    return active.length > 0 && active.every((order) => PAID_STATUS.includes(order.status) && !isDisputed(order))
}

export const isReturned = (orders) =>
    orders.some((order) => isCancelled(order) || isDisputed(order) || hasPartialRefund(order))

// Los cobros de Mercado Pago de la venta
export const getPaymentIds = (orders) =>
    orders.flatMap(({ payments = [] }) => payments).filter(({ id }) => id).map(({ id }) => String(id))

export const getProductsTotal = (orders) =>
    round(getActiveOrders(orders).reduce((total, order) => total + Number(order.total_amount), 0))

export const getBuyerName = ({ buyer = {} }) =>
    [buyer.first_name, buyer.last_name].filter(Boolean).join(' ') || buyer.nickname || ''

const getRecipient = (billingInfo) => {
    const { name, last_name: lastName, identification = {}, taxes } = billingInfo || {}
    const document = String(identification.number || '').replace(/\D/g, '')
    const documentType = getDocumentType(document)
    const description = taxes?.taxpayer_type?.description?.trim().toLowerCase()
    const recipient = {
        destinatary: [name, lastName].filter(Boolean).join(' ').trim(),
        destinataryDocumentType: documentType,
        destinataryDocument: documentType ? document : '',
        // Con un DNI y sin otro dato es un consumidor final. Con un CUIT no se puede adivinar
        destinataryVatCondition: description ? vatConditions[description] : (documentType === DNI && FINAL_CONSUMER) || undefined,
    }
    if (identification.type?.toUpperCase() === 'CUIL' && documentType === CUIT && recipient.destinataryVatCondition === FINAL_CONSUMER) {
        return { ...recipient, destinataryDocumentType: DNI, destinataryDocument: getDniFromCuil(document) }
    }
    return recipient
}

const getInvoiceType = ({ destinataryDocumentType, destinataryVatCondition }, cuit) => {
    if (cuit.registerType === 'MONOTRIBUTO') return 'C'
    if (destinataryVatCondition) return [REGISTERED, MONOTRIBUTO].includes(destinataryVatCondition) ? 'A' : 'B'
    return destinataryDocumentType === CUIT ? 'A' : 'B'
}

// Arma la factura de una venta. En `missing` queda lo que tiene que resolver el usuario antes de emitirla.
// El precio es el que pagó el comprador: los cargos de Mercado Libre no se descuentan, los factura Mercado Libre
export const orderToInvoice = ({ orders, billingInfo, shippingCost, hasFiscalDocument }, cuit) => {
    const missing = []
    const active = getActiveOrders(orders)
    const iva = cuit.vat ?? 21
    const recipient = getRecipient(billingInfo)
    const invoiceType = getInvoiceType(recipient, cuit)
    const products = active
        .flatMap(({ order_items: items = [] }) => items)
        .map(({ item, quantity, unit_price: price }) => ({ description: item?.title, units: Number(quantity), unitValue: Number(price), iva }))
        .filter(({ units, unitValue }) => units && unitValue)
    const items = [
        ...products,
        ...(shippingCost > 0 ? [{ description: 'Envío', units: 1, unitValue: round(shippingCost), iva }] : []),
    ]

    if (hasFiscalDocument) missing.push('La venta ya tiene una factura en Mercado Libre')
    if (hasFiscalDocument === undefined) missing.push('No pudimos comprobar si la venta ya tiene una factura en Mercado Libre')
    if (!recipient.destinatary) missing.push('Falta el nombre del comprador')
    if (!recipient.destinataryDocumentType) missing.push('Falta un DNI o CUIT válido del comprador')
    else if (!recipient.destinataryVatCondition) missing.push('Falta la condición frente al IVA del comprador')
    else if (invoiceType === 'A' && recipient.destinataryDocumentType === DNI) missing.push('Falta el CUIT del comprador para la factura A')
    if (active.some((order) => order.currency_id !== 'ARS')) missing.push('La venta no está en pesos argentinos')
    if (shippingCost === undefined) missing.push('No pudimos confirmar cuánto pagó el comprador por el envío')
    if (active.some(hasPartialRefund)) missing.push('La venta tiene una devolución parcial: revisá el importe')
    if (active.some(hasCoupon)) missing.push('La venta tiene un cupón de descuento: revisá el importe')
    if (active.some((order) => hasFlow(order, SPECIAL_FLOWS))) {
        missing.push('Es una venta especial (internacional, con reserva, contrato o suscripción): revisá los datos')
    }
    if (!products.length) missing.push('La venta no tiene un importe para facturar')
    else if (getItemsTotal(products) !== getProductsTotal(orders)) {
        missing.push('Los importes de los productos no coinciden con el total de la venta')
    }

    return { missing, invoiceData: { invoiceType, ...recipient, destinataryAddress: '', items } }
}
