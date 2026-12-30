import errors from 'common-errors'
import { creditTypes, invoiceTypes } from '../constants/AFIP'
import { BATCH_SOURCE, BATCH_STATUS, ITEM_STATUS, MAX_BATCH_ITEMS } from '../constants/invoiceBatches'
import { toArgentineDay } from '../utils/dates'
import CuitService from './cuitService'
import InvoiceBatchStore from './invoiceBatchStore'
import SalesService from './sales/salesService'

const ALLOWED_TYPES = Object.keys(invoiceTypes).filter((type) => !creditTypes.includes(type))

const isBlank = (value) => [undefined, null].includes(value) || !String(value).trim()

const parseDate = (value, label) => {
    if (isBlank(value)) return undefined
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) throw new errors.ValidationError(`${label}: la fecha no es válida`)
    return toArgentineDay(date)
}

const parseItem = (item, label) => {
    const { description, units, unitValue, iva } = item || {}
    if (isBlank(description) || isBlank(iva) || ![units, unitValue].every(Number.isFinite)) {
        throw new errors.ValidationError(`${label}: revisá la descripción, las unidades, el precio y el IVA de los ítems`)
    }
    return { description: String(description), units, unitValue, iva: String(iva) }
}

// Solo los campos conocidos: el número, el estado y la venta los pone el servidor
const parseInvoice = (invoice, index, today) => {
    const { row, invoiceType, destinatary, destinataryDocument, destinataryDocumentType, destinataryAddress, destinataryVatCondition, items } = invoice || {}
    const label = `Fila ${Number.isInteger(row) ? row : index + 1}`
    if (!ALLOWED_TYPES.includes(invoiceType)) throw new errors.ValidationError(`${label}: el tipo de factura no es válido`)
    if ([destinatary, destinataryDocument, destinataryDocumentType].some(isBlank)) {
        throw new errors.ValidationError(`${label}: falta el nombre o el documento del destinatario`)
    }
    if (!Array.isArray(items) || !items.length) throw new errors.ValidationError(`${label}: la factura no tiene ítems`)
    return {
        label,
        invoiceData: {
            date: parseDate(invoice.date, label) || today,
            startDate: parseDate(invoice.startDate, label),
            endDate: parseDate(invoice.endDate, label),
            invoiceType,
            destinatary: String(destinatary),
            destinataryDocument: String(destinataryDocument),
            destinataryDocumentType: String(destinataryDocumentType),
            destinataryAddress: isBlank(destinataryAddress) ? undefined : String(destinataryAddress),
            destinataryVatCondition: isBlank(destinataryVatCondition) ? undefined : Number(destinataryVatCondition),
            items: items.map((item) => parseItem(item, label)),
        },
    }
}

const parseSale = (sale) => {
    const { channel, accountId, orderId, number } = sale || {}
    if ([accountId, orderId].some(isBlank)) throw new errors.ValidationError('La venta no es válida')
    return {
        label: `${SalesService.getChannelName(channel)} #${isBlank(number) ? orderId : number}`,
        sale: { channel, accountId: String(accountId), orderId: String(orderId) },
    }
}

const checkCount = (items) => {
    if (!Array.isArray(items) || !items.length) throw new errors.ValidationError('No hay facturas para emitir')
    if (items.length > MAX_BATCH_ITEMS) {
        throw new errors.ValidationError(`Podés emitir hasta ${MAX_BATCH_ITEMS} facturas por vez. Dividilas en partes`)
    }
}

const parseItems = ({ source, invoices, sales }, today) => {
    if (source === BATCH_SOURCE.SPREADSHEET) {
        checkCount(invoices)
        // AFIP no acepta una factura con fecha anterior a la última
        return invoices
            .map((invoice, index) => parseInvoice(invoice, index, today))
            .sort((previous, next) => previous.invoiceData.date - next.invoiceData.date)
    }
    if (source === BATCH_SOURCE.SALES) {
        checkCount(sales)
        return sales.map(parseSale)
    }
    throw new errors.ValidationError('El origen de las facturas no es válido')
}

// Lo que ve el usuario mientras se emiten y al terminar
const toSummary = (batch) => {
    if (!batch || batch.dismissedAt) return null
    const { _id, source, status, stopRequested, error, items, createdAt, finishedAt } = batch
    const count = (...statuses) => items.filter((item) => statuses.includes(item.status)).length
    return {
        id: String(_id),
        source,
        status,
        active: [BATCH_STATUS.QUEUED, BATCH_STATUS.RUNNING].includes(status),
        stopRequested: Boolean(stopRequested),
        verifying: items.some(({ verifying }) => verifying),
        total: items.length,
        issued: count(ITEM_STATUS.PROCESSED),
        failed: count(ITEM_STATUS.REJECTED, ITEM_STATUS.PENDING),
        skipped: count(ITEM_STATUS.SKIPPED),
        failures: items
            .filter((item) => [ITEM_STATUS.REJECTED, ITEM_STATUS.PENDING].includes(item.status))
            .map(({ label, reason }) => ({ label, reason })),
        // Para saber cuáles volver a cargar
        skippedLabels: items.filter((item) => item.status === ITEM_STATUS.SKIPPED).map(({ label }) => label),
        error,
        createdAt,
        finishedAt,
    }
}

class InvoiceBatchService {
    static async create(cuitId, user, data = {}) {
        await CuitService.one(user.organization, cuitId)
        const today = toArgentineDay(new Date())
        await InvoiceBatchStore.create({
            organization: user.organization,
            cuit: String(cuitId),
            createdBy: String(user._id),
            source: data.source,
            saveToCatalog: data.saveToCatalog === true,
            date: today,
            items: parseItems(data, today),
        })
        return toSummary(await InvoiceBatchStore.findCurrent(cuitId))
    }

    static async getCurrent(cuitId, organization) {
        await CuitService.one(organization, cuitId)
        return toSummary(await InvoiceBatchStore.findCurrent(cuitId))
    }

    static async stop(cuitId, organization, batchId) {
        await CuitService.one(organization, cuitId)
        await InvoiceBatchStore.requestStop(cuitId, batchId)
        return toSummary(await InvoiceBatchStore.findCurrent(cuitId))
    }

    static async dismiss(cuitId, organization, batchId) {
        await CuitService.one(organization, cuitId)
        await InvoiceBatchStore.dismiss(cuitId, batchId)
    }
}

export default InvoiceBatchService
