import errors from 'common-errors'
import { creditTypes } from '../constants/AFIP'
import invoiceModel from '../models/invoicer/Invoice'
import { formatAmount, getInvoiceLetter, isCreditNote } from '../utils/invoiceLabels'
import { getVatTypes, roundDecimals } from '../utils/invoiceTotals'

const NOTE_FIELDS = 'number invoiceType status items issuer asociatedInvoice asociatedSalePoint'

const getTotal = ({ items }, cuit) => {
    const { totalAmount, totalIva, notTaxedAmount, excentAmount } = getVatTypes(items, cuit)
    return roundDecimals(totalAmount + totalIva + notTaxedAmount + excentAmount)
}

// Sin emisor guardado, el CUIT no cambió de punto de venta desde que se emitió
const getSalePoint = ({ issuer }, cuit) => Number(issuer?.salePoint ?? cuit.salePoint)

// El número solo no alcanza: se repite en cada letra y en cada punto de venta
const isCreditedBy = (invoice, note, cuit) => Number(note.asociatedInvoice) === invoice.number
    && getInvoiceLetter(note) === getInvoiceLetter(invoice)
    && Number(note.asociatedSalePoint || getSalePoint(note, cuit)) === getSalePoint(invoice, cuit)

const findNotes = (cuitId, numbers, status) => invoiceModel.find(
    { cuit: String(cuitId), status, invoiceType: { $in: creditTypes }, asociatedInvoice: { $in: numbers } },
    NOTE_FIELDS,
    { lean: true },
)

const getCredited = (invoice, notes, cuit) => roundDecimals(notes
    .filter((note) => isCreditedBy(invoice, note, cuit))
    .reduce((total, note) => total + getTotal(note, cuit), 0))

// Las v1 no guardan los ítems, y no se les puede generar una nota de crédito
const isCreditable = (invoice) => invoice.status === 'PROCESSED' && invoice.version !== 'v1' && !isCreditNote(invoice)

class CreditNoteService {
    // Agrega a cada factura cuánto se acreditó y si con eso quedó anulada
    static async withCredits(cuit, invoices) {
        const numbers = invoices.filter(isCreditable).map(({ number }) => number)
        if (!numbers.length) return invoices
        const notes = await findNotes(cuit._id, numbers, 'PROCESSED')
        return invoices.map((invoice) => {
            const creditedAmount = isCreditable(invoice) ? getCredited(invoice, notes, cuit) : 0
            return creditedAmount > 0
                ? { ...invoice, creditedAmount, annulled: creditedAmount >= getTotal(invoice, cuit) }
                : invoice
        })
    }

    // AFIP acepta varias notas de crédito de una misma factura, aunque entre todas la superen
    static async checkAvailable(cuit, note, total) {
        const number = Number(note.asociatedInvoice)
        const candidates = await invoiceModel.find(
            { cuit: String(cuit._id), number, invoiceType: getInvoiceLetter(note), status: 'PROCESSED' }, null, { lean: true },
        )
        // La nota sale con el punto de venta actual del CUIT, no con el emisor que mande el navegador
        const newNote = { ...note, issuer: undefined }
        const invoice = candidates.find((candidate) => isCreditable(candidate) && isCreditedBy(candidate, newNote, cuit))
        // Puede no estar en Facturama: AFIP valida que exista
        if (!invoice) return

        // Las pendientes también cuentan: AFIP pudo haberlas emitido
        const notes = await findNotes(cuit._id, [number], { $in: ['PROCESSED', 'PENDING'] })
        const available = roundDecimals(getTotal(invoice, cuit) - getCredited(invoice, notes, cuit))
        if (total <= available) return
        if (notes.some((other) => other.status === 'PENDING' && isCreditedBy(invoice, other, cuit))) {
            throw new errors.ValidationError('Ya hay una nota de crédito pendiente de esta factura. Verificala desde la lista antes de generar otra')
        }
        if (available <= 0) {
            throw new errors.ValidationError('Esta factura ya está anulada')
        }
        throw new errors.ValidationError(`La nota de crédito no puede superar lo que queda de la factura: ${formatAmount(available)}`)
    }
}

export default CreditNoteService
