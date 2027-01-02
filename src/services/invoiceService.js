import invoiceModel from "../models/invoicer/Invoice";
import errors from 'common-errors'
import { invoiceTypes } from '../constants/AFIP'
import { invoiceOrigins } from '../constants/invoiceOrigins'

const DEFAULT_LIMIT = 10
const MAX_LIMIT = 100

// El texto se busca tal cual: "(" o "." no son parte de una expresión regular
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const STATUSES = ['PENDING', 'PROCESSED', 'REJECTED']

// Las fechas de las facturas son días guardados como medianoche UTC. Recibe AAAA-MM-DD
const parseDay = (value) => {
    const day = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(value) : null
    // Según el motor, el 31 de febrero es inválido o pasa a marzo
    if(!day || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value) {
        throw new errors.ValidationError('Elegí un período válido')
    }
    return day
}

const getDateRange = (dateFrom, dateTo) => {
    const range = {}
    if(dateFrom) range.$gte = parseDay(dateFrom)
    if(dateTo) {
        // Hasta el final de ese día: las facturas viejas pueden tener hora
        const nextDay = parseDay(dateTo)
        nextDay.setUTCDate(nextDay.getUTCDate() + 1)
        range.$lt = nextDay
    }
    return range
}

const getSearch = (cuitId, {filter, status, origin, invoiceType, dateFrom, dateTo}) => {
    // Un objeto como {$ne: ...} llegaría a la consulta
    if(status && !STATUSES.includes(status)) throw new errors.ValidationError('Elegí un estado de factura válido')
    if(origin && !invoiceOrigins.includes(origin)) throw new errors.ValidationError('Elegí un origen de factura válido')
    if(invoiceType && !Object.keys(invoiceTypes).includes(invoiceType)) throw new errors.ValidationError('Elegí un tipo de factura válido')
    const base = {
        cuit: cuitId,
        ...(status && {status}),
        ...(origin && {origin}),
        ...(invoiceType && {invoiceType}),
        ...((dateFrom || dateTo) && {date: getDateRange(dateFrom, dateTo)}),
    }
    const text = String(filter ?? '').trim()
    if(!text) return base
    const regexFilter = new RegExp(escapeRegExp(text), 'i')
    return {
        ...base,
        $or: [
            // Una condición vacía coincidiría con todas las facturas
            ...(/^\d+$/.test(text) ? [{number: Number(text)}] : []),
            {destinatary: regexFilter},
            {destinataryDocument: regexFilter},
        ],
    }
}

class InvoiceService {
    static async all(id, {skip, limit, ...search} = {}) {
        const where = getSearch(id, search)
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