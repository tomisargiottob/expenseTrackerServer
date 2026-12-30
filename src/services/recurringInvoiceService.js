import errors from 'common-errors'
import mongoose from 'mongoose'
import { vatConditionLabels, vatConditionsByClass } from '../constants/AFIP'
import { MAX_INTERVAL, RUN_STATUS, SCHEDULE_UNIT } from '../constants/recurringInvoices'
import { toArgentineDay } from '../utils/dates'
import { getFirstDate, skipPastDates } from '../utils/schedule'
import { ivaOptions } from './catalogService'
import CuitService from './cuitService'
import InvoiceBatchService from './invoiceBatchService'
import { parseRecipient } from './invoiceDeliveryService'
import { parseInvoiceMessages } from './invoiceDesign'
import { getRecipient, issueRuns, withCustomer } from './recurringInvoiceIssuer'
import RecurringInvoiceStore from './recurringInvoiceStore'

const MAX_ITEMS = 100
const NOT_FOUND = 'La factura recurrente no existe'
const NOT_TO_APPROVE = 'Esta factura ya no está pendiente de aprobación'
const { TO_APPROVE, QUEUED } = RUN_STATUS

const isValidId = (value) => typeof value === 'string' && mongoose.isValidObjectId(value)

const isIntegerBetween = (value, min, max) => Number.isInteger(value) && value >= min && value <= max

const checkCustomer = async (cuitId, id, invoiceType) => {
    const customer = isValidId(id) && (await RecurringInvoiceStore.findCustomers(cuitId, [id])).get(id)
    if (!customer) throw new errors.ValidationError('Elegí un cliente de la lista')
    if (!vatConditionsByClass[invoiceType].includes(customer.vatCondition)) {
        throw new errors.ValidationError(`No se puede hacer una factura ${invoiceType} a un cliente con condición ${vatConditionLabels[customer.vatCondition]}`)
    }
}

const parseInvoiceType = (value, { registerType }) => {
    const allowed = registerType === 'MONOTRIBUTO' ? ['C'] : ['A', 'B']
    if (!allowed.includes(value)) throw new errors.ValidationError('Elegí el tipo de factura')
    return value
}

const isAmount = (value) => typeof value === 'number' && Number.isFinite(value) && value > 0

const parseItem = ({ product, description, units, unitValue, iva } = {}) => {
    const name = typeof description === 'string' ? description.trim() : ''
    if (!name || !isAmount(units) || !isAmount(unitValue) || !ivaOptions.includes(String(iva))) {
        throw new errors.ValidationError('Revisá la descripción, las unidades, el precio y el IVA de los ítems')
    }
    return { ...(isValidId(product) && { product }), description: name, units, unitValue, iva: String(iva) }
}

const parseItems = (items) => {
    if (!Array.isArray(items) || !items.length) throw new errors.ValidationError('Agregá al menos un ítem')
    if (items.length > MAX_ITEMS) throw new errors.ValidationError(`La factura puede tener hasta ${MAX_ITEMS} ítems`)
    return items.map((item) => parseItem(item || {}))
}

// Lo que tienen en común la recurrente y la factura de una fecha
const parseInvoice = async (cuit, data) => {
    const invoiceType = parseInvoiceType(data.invoiceType, cuit)
    await checkCustomer(String(cuit._id), data.customer, invoiceType)
    return {
        customer: data.customer,
        invoiceType,
        items: parseItems(data.items),
        mailTo: parseRecipient(data.mailTo) ?? '',
        ...parseInvoiceMessages(data),
    }
}

const parseSchedule = ({ unit, interval, weekday, monthDay } = {}) => {
    if (!Object.values(SCHEDULE_UNIT).includes(unit) || !isIntegerBetween(interval, 1, MAX_INTERVAL)) {
        throw new errors.ValidationError(`Elegí cada cuánto se repite, hasta cada ${MAX_INTERVAL} semanas o meses`)
    }
    if (unit === SCHEDULE_UNIT.WEEK) {
        if (!isIntegerBetween(weekday, 0, 6)) throw new errors.ValidationError('Elegí el día de la semana')
        return { unit, interval, weekday }
    }
    if (!isIntegerBetween(monthDay, 1, 31)) throw new errors.ValidationError('Elegí un día del mes entre 1 y 31')
    return { unit, interval, monthDay }
}

const parseStartDate = (value, today) => {
    const date = typeof value === 'string' ? toArgentineDay(new Date(value)) : new Date(NaN)
    if (Number.isNaN(date.getTime())) throw new errors.ValidationError('Elegí desde cuándo se factura')
    if (date < today) throw new errors.ValidationError('La fecha desde la que se factura no puede ser anterior a hoy')
    return date
}

const parseRecurring = async (cuit, data) => {
    const schedule = parseSchedule(data.schedule || {})
    const startDate = parseStartDate(data.startDate, toArgentineDay(new Date()))
    if (typeof data.automatic !== 'boolean') throw new errors.ValidationError('Elegí si se factura directamente o si la vas a aprobar')
    return { ...await parseInvoice(cuit, data), schedule, nextDate: getFirstDate(schedule, startDate), automatic: data.automatic }
}

// Con los datos que tienen hoy los productos elegidos. Uno que se eliminó conserva los últimos
const getCurrentItems = (items, products) => items.map(({ product, ...item }) => {
    const current = product && products.get(String(product))
    if (!current) return item
    return { product: String(product), description: current.name, units: item.units, unitValue: current.unitValue, iva: current.iva }
})

const getProductIds = (recurrings) => recurrings.flatMap(({ items }) => items.map(({ product }) => product).filter(Boolean))

const toRecurring = (recurring, customers, products) => {
    const { _id, customer, invoiceType, items, schedule, nextDate, automatic, mailTo, footerNote, mailMessage, active } = recurring
    return {
        id: String(_id),
        customer: String(customer),
        customerName: customers.get(String(customer))?.name,
        invoiceType,
        items: getCurrentItems(items, products),
        schedule,
        nextDate,
        automatic,
        mailTo,
        footerNote,
        mailMessage,
        active,
    }
}

const toRun = ({ _id, recurringInvoice, customer, scheduledFor, status, reason, automatic, invoiceData }, customers) => {
    const { destinatary, invoiceType, items, mailTo, footerNote, mailMessage } = withCustomer(invoiceData, customers.get(String(customer)))
    return {
        id: String(_id),
        recurringInvoice: String(recurringInvoice),
        customer: String(customer),
        customerName: destinatary,
        scheduledFor,
        status,
        reason,
        automatic,
        invoiceType,
        items,
        mailTo,
        footerNote,
        mailMessage,
    }
}

// La factura de una fecha, con los precios de ese día
const getInvoiceData = ({ invoiceType, mailTo, footerNote, mailMessage }, customer, items) => ({
    invoiceType,
    ...getRecipient(customer),
    items: items.map(({ description, units, unitValue, iva }) => ({ description, units, unitValue, iva })),
    // Sin los vacíos: en este campo Mongo los guardaría como null
    ...(mailTo && { mailTo }),
    ...(footerNote && { footerNote }),
    ...(mailMessage && { mailMessage }),
})

class RecurringInvoiceService {
    static async all(organization, cuitId) {
        await CuitService.one(organization, cuitId)
        const [recurrings, runs] = await Promise.all([RecurringInvoiceStore.find(cuitId), RecurringInvoiceStore.findOpenRuns(cuitId)])
        const [customers, products] = await Promise.all([
            RecurringInvoiceStore.findCustomers(cuitId, [...recurrings, ...runs].map(({ customer }) => customer)),
            RecurringInvoiceStore.findProducts(cuitId, getProductIds(recurrings)),
        ])
        return {
            recurringInvoices: recurrings.map((recurring) => toRecurring(recurring, customers, products)),
            runs: runs.map((run) => toRun(run, customers)),
        }
    }

    static async create(organization, cuitId, data = {}) {
        const cuit = await CuitService.one(organization, cuitId)
        await RecurringInvoiceStore.create({ ...await parseRecurring(cuit, data), organization, cuit: cuitId })
    }

    static async update(organization, cuitId, id, data = {}) {
        const cuit = await CuitService.one(organization, cuitId)
        if (!await RecurringInvoiceStore.update(cuitId, id, await parseRecurring(cuit, data))) throw new errors.NotFoundError(NOT_FOUND)
    }

    // Al reanudarla no se factura lo que pasó en pausa
    static async setActive(organization, cuitId, id, active) {
        await CuitService.one(organization, cuitId)
        if (typeof active !== 'boolean') throw new errors.ValidationError('Indicá si la querés pausar o reanudar')
        const recurring = await RecurringInvoiceStore.findOne(cuitId, id)
        if (!recurring) throw new errors.NotFoundError(NOT_FOUND)
        const nextDate = active && !recurring.active
            ? skipPastDates(recurring.schedule, recurring.nextDate, toArgentineDay(new Date()))
            : recurring.nextDate
        await RecurringInvoiceStore.update(cuitId, id, { active, nextDate })
    }

    static async remove(organization, cuitId, id) {
        await CuitService.one(organization, cuitId)
        if (!await RecurringInvoiceStore.remove(cuitId, id)) throw new errors.NotFoundError(NOT_FOUND)
    }

    // Genera la factura que corresponde a nextDate
    static async createRun(recurring) {
        const { _id, organization, cuit, customer: customerId, automatic, nextDate } = recurring
        const customer = (await RecurringInvoiceStore.findCustomers(cuit, [customerId])).get(String(customerId))
        if (!customer) throw new Error('El cliente ya no existe')
        const products = await RecurringInvoiceStore.findProducts(cuit, getProductIds([recurring]))
        await RecurringInvoiceStore.createRun({
            organization,
            cuit,
            recurringInvoice: _id,
            customer: customerId,
            scheduledFor: nextDate,
            automatic,
            status: automatic ? QUEUED : TO_APPROVE,
            invoiceData: getInvoiceData(recurring, customer, getCurrentItems(recurring.items, products)),
        })
    }

    // Cambia solo la factura de esa fecha
    static async updateRun(organization, cuitId, runId, data = {}) {
        const cuit = await CuitService.one(organization, cuitId)
        const invoice = await parseInvoice(cuit, data)
        const customer = (await RecurringInvoiceStore.findCustomers(cuitId, [invoice.customer])).get(invoice.customer)
        const changes = { customer: invoice.customer, invoiceData: getInvoiceData(invoice, customer, invoice.items) }
        if (!await RecurringInvoiceStore.updateRun(runId, [TO_APPROVE], changes, cuitId)) throw new errors.ValidationError(NOT_TO_APPROVE)
    }

    static async discardRun(organization, cuitId, runId) {
        await CuitService.one(organization, cuitId)
        const changes = { status: RUN_STATUS.DISCARDED, finishedAt: new Date() }
        if (!await RecurringInvoiceStore.updateRun(runId, [TO_APPROVE, QUEUED], changes, cuitId)) throw new errors.ValidationError(NOT_TO_APPROVE)
    }

    // Devuelve la carga que las está emitiendo
    static async approve(user, cuitId, ids) {
        const { organization } = user
        await CuitService.one(organization, cuitId)
        if (!Array.isArray(ids) || !ids.length || !ids.every(isValidId)) throw new errors.ValidationError('Elegí las facturas que querés aprobar')
        const count = await issueRuns({ cuit: cuitId, organization, createdBy: String(user._id) }, ids, TO_APPROVE)
        if (!count) throw new errors.ValidationError('Esas facturas ya no están pendientes de aprobación')
        return InvoiceBatchService.getCurrent(cuitId, organization)
    }
}

export default RecurringInvoiceService
