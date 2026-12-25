import invoiceModel from "../models/invoicer/Invoice";
import errors from 'common-errors'

const DEFAULT_LIMIT = 10
const MAX_LIMIT = 100

// El texto se busca tal cual: "(" o "." no son parte de una expresión regular
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const getSearch = (cuitId, filter) => {
    const text = String(filter ?? '').trim()
    if(!text) return {cuit: cuitId}
    const regexFilter = new RegExp(escapeRegExp(text), 'i')
    return {
        cuit: cuitId,
        $or: [
            // Una condición vacía coincidiría con todas las facturas
            ...(/^\d+$/.test(text) ? [{number: Number(text)}] : []),
            {destinatary: regexFilter},
            {destinataryDocument: regexFilter},
        ],
    }
}

class InvoiceService {
    static async all(id, skip, limit, filter) {
        const where = getSearch(id, filter)
        // Para Mongo, un límite de 0 es "sin límite"
        const pageSize = Math.min(Math.max(parseInt(limit) || DEFAULT_LIMIT, 1), MAX_LIMIT)
        const offset = Math.max(parseInt(skip) || 0, 0)
        const count = await invoiceModel.count(where)
        const invoices = await invoiceModel.find(where).sort({createdAt: -1}).skip(offset).limit(pageSize)
        return { invoices: invoices.map((invoice)=> invoice.toJSON()), count }
    }
    static async one(id, cuitId) {
        const invoice = await invoiceModel.findOne({_id:id, cuit: cuitId})
        if(!invoice) {
            throw new errors.NotFoundError('Factura no encontrada')
        }
        return invoice.toJSON()
    }
}

export default InvoiceService