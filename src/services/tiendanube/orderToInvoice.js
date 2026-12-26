import { FINAL_CONSUMER } from '../../constants/AFIP'
import { DNI, getDocumentType, getItemsTotal, round } from '../sales/invoiceData'

const getInvoiceType = (order, cuit) => {
    if (cuit.registerType === 'MONOTRIBUTO') return 'C'
    // Tiendanube completa este campo solo si el comprador pidió Factura A
    return order.billing_document_type?.toLowerCase() === 'cuit' ? 'A' : 'B'
}

const getItems = (order, cuit) => {
    const iva = cuit.vat ?? 21
    const products = (order.products || [])
        .map(({ name, quantity, price }) => ({ description: name, units: Number(quantity), unitValue: Number(price), iva }))
        .filter(({ units, unitValue }) => units && unitValue)
    const productsTotal = getItemsTotal(products)
    const discount = round(Number(order.discount) || 0)
    // La venta no informa el costo de envío: es lo que falta para llegar al total
    const shipping = round(Number(order.total) - productsTotal + discount)

    return {
        items: [
            ...products,
            ...(discount > 0 ? [{ description: 'Descuento', units: 1, unitValue: -discount, iva }] : []),
            ...(shipping > 0 ? [{ description: 'Envío', units: 1, unitValue: shipping, iva }] : []),
        ],
        amountsMatch: shipping >= 0 && productsTotal === round(Number(order.subtotal)),
    }
}

export const isPaid = (order) => order.payment_status === 'paid' && order.status !== 'cancelled'

// gateway_id es el identificador que le puso el medio de pago. Los de Mercado Pago son números largos:
// lo demás se descarta, porque un valor que se repite entre pedidos impediría facturarlos
export const getPaymentIds = ({ gateway_id: id }) => (/^\d{8,}$/.test(id ?? '') ? [String(id)] : [])

export const getCustomerName = (order) =>
    ((order.billing_customer_type === 'company' && order.billing_business_name) || order.billing_name || order.contact_name || '').trim()

// Arma la factura de una venta. En `missing` queda lo que tiene que resolver el usuario antes de emitirla.
export const orderToInvoice = (order, cuit) => {
    const missing = []
    const invoiceType = getInvoiceType(order, cuit)
    const destinatary = getCustomerName(order)
    const document = (order.contact_identification || '').replace(/\D/g, '')
    const destinataryDocumentType = getDocumentType(document)
    const isFinalConsumer = destinataryDocumentType === DNI && invoiceType !== 'A'
    const { items, amountsMatch } = getItems(order, cuit)

    if (!destinatary) missing.push('Falta el nombre del comprador')
    if (!destinataryDocumentType) missing.push('Falta un DNI o CUIT válido del comprador')
    else if (invoiceType === 'A' && destinataryDocumentType === DNI) missing.push('Falta el CUIT del comprador para la factura A')
    // Tiendanube no informa la condición frente al IVA y con un CUIT no se puede adivinar
    else if (!isFinalConsumer) missing.push('Falta la condición frente al IVA del comprador')
    if (order.currency !== 'ARS') missing.push('La venta no está en pesos argentinos')
    if (!(Number(order.total) > 0)) missing.push('La venta no tiene un importe para facturar')
    else if (!amountsMatch) missing.push('Los importes de los productos no coinciden con el total de la venta')

    return {
        missing,
        invoiceData: {
            invoiceType,
            destinatary,
            destinataryDocumentType,
            destinataryDocument: destinataryDocumentType ? document : '',
            destinataryAddress: '',
            destinataryVatCondition: isFinalConsumer ? FINAL_CONSUMER : undefined,
            items,
        },
    }
}
