import { creditTypes } from '../constants/AFIP'

export const isCreditNote = ({ invoiceType }) => creditTypes.includes(invoiceType)

export const getInvoiceLetter = ({ invoiceType }) => invoiceType.slice(-1)

export const getInvoiceLabel = (invoice) =>
    `${isCreditNote(invoice) ? 'Nota de crédito' : 'Factura'} ${getInvoiceLetter(invoice)}`

export const formatInvoiceNumber = (number, { salePoint }) =>
    `${String(salePoint).padStart(5, '0')}-${String(number).padStart(8, '0')}`

export const formatAmount = (amount) =>
    `$ ${amount.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

// Sin los caracteres que Windows no admite en un archivo
export const getInvoiceFileName = (invoice, cuit) =>
    `${getInvoiceLabel(invoice)} ${formatInvoiceNumber(invoice.number, cuit)} ${cuit.fullname}`
        .replace(/[\\/:*?"<>|\r\n]/g, ' ').replace(/[\s.]+$/, '') + '.pdf'
