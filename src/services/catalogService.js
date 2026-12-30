import errors from 'common-errors'
import mongoose from 'mongoose'
import customerModel from '../models/invoicer/Customer'
import productModel, { NAME_COLLATION } from '../models/invoicer/Product'
import recurringInvoiceModel from '../models/invoicer/RecurringInvoice'
import { DNI_DOCUMENT_TYPE, FINAL_CONSUMER, FINAL_CONSUMER_DOCUMENT_TYPE, vatConditionLabels } from '../constants/AFIP'
import { isValidEmail } from '../utils/email'
import { vatRates } from '../utils/invoiceTotals'
import CuitService from './cuitService'

const CUIT_DOCUMENT_TYPE = '80'
const DUPLICATE_KEY = 11000

const documentRules = new Map(Object.entries({
    [DNI_DOCUMENT_TYPE]: { pattern: /^\d{7,8}$/, message: 'Ingresá un DNI de 7 u 8 números' },
    [CUIT_DOCUMENT_TYPE]: { pattern: /^\d{11}$/, message: 'Ingresá un CUIT de 11 números' },
}))
export const ivaOptions = [...Object.values(vatRates).map(String), 'Exento', 'No gravado']

const parseText = (value) => (typeof value === 'string' ? value.trim() : '')

// Solo un consumidor final puede no tener documento
const parseDocument = ({ documentType, document, vatCondition }) => {
    const isMissing = [undefined, null].includes(document) || (typeof document === 'string' && !document.trim())
    if (isMissing && vatCondition === FINAL_CONSUMER) return { documentType: FINAL_CONSUMER_DOCUMENT_TYPE, document: '' }
    const rule = documentRules.get(documentType)
    if (!rule) throw new errors.ValidationError('Elegí el tipo de documento')
    const digits = parseText(document).replace(/[.\-\s]/g, '')
    if (!rule.pattern.test(digits)) throw new errors.ValidationError(rule.message)
    return { documentType, document: digits }
}

// Solo los campos conocidos: el resto de lo que llegue se descarta
const parseCustomer = ({ name, documentType, document, vatCondition, email } = {}) => {
    const customerName = parseText(name)
    if (!customerName) throw new errors.ValidationError('Ingresá el nombre o la razón social')
    const customerDocument = parseDocument({ documentType, document, vatCondition })
    if (typeof vatCondition !== 'number' || !vatConditionLabels[vatCondition]) {
        throw new errors.ValidationError('Elegí la condición frente al IVA')
    }
    const customerEmail = parseText(email)
    if (customerEmail && !isValidEmail(customerEmail)) throw new errors.ValidationError('El correo electrónico no es válido')
    return { name: customerName, ...customerDocument, vatCondition, email: customerEmail }
}

const parseProduct = ({ name, unitValue, iva } = {}) => {
    const productName = parseText(name)
    if (!productName) throw new errors.ValidationError('Ingresá el nombre del producto')
    if (typeof unitValue !== 'number' || !Number.isFinite(unitValue) || unitValue <= 0) {
        throw new errors.ValidationError('Ingresá un precio mayor a 0')
    }
    if (!ivaOptions.includes(iva)) throw new errors.ValidationError('Elegí un porcentaje de IVA permitido por AFIP')
    return { name: productName, unitValue, iva }
}

const catalogs = {
    customers: {
        model: customerModel,
        parse: parseCustomer,
        duplicated: 'Ya tenés un cliente con ese documento',
        notFound: 'El cliente no existe',
        checkRemoval: async (cuit, customer) => {
            if (await recurringInvoiceModel.exists({ cuit, customer })) {
                throw new errors.ValidationError('Este cliente tiene facturas recurrentes. Eliminalas antes de eliminarlo')
            }
        },
    },
    products: {
        model: productModel,
        parse: parseProduct,
        duplicated: 'Ya tenés un producto con ese nombre',
        notFound: 'El producto no existe',
    },
}

const toItem = ({ _id, ...data }) => {
    const item = { ...data, id: String(_id) }
    delete item.__v
    delete item.cuit
    return item
}

const rejectDuplicated = (message) => (err) => {
    throw err.code === DUPLICATE_KEY ? new errors.ValidationError(message) : err
}

// Lo que no se puede guardar no impide guardar el resto de la factura
const parseOrSkip = (parse, data) => {
    try {
        return [parse(data)]
    } catch (err) {
        if (err instanceof errors.ValidationError) return []
        throw err
    }
}

// Agrega lo que falta. Lo que ya está no cambia: un descuento puntual no modifica el precio guardado
const insertMissing = async (model, operations) => {
    if (!operations.length) return
    try {
        await model.bulkWrite(operations, { ordered: false })
    } catch (err) {
        // Otra factura lo agregó al mismo tiempo
        if (err.code !== DUPLICATE_KEY) throw err
    }
}

// Completa el documento y el correo que le faltaban al cliente elegido en la factura. Lo que ya tenía no cambia
const completeCustomer = async (cuit, _id, { document = '', documentType, vatCondition } = {}, mailTo) => {
    if (typeof _id !== 'string' || !mongoose.isValidObjectId(_id)) return
    if (document) {
        try {
            await customerModel.updateOne({ _id, cuit, document: '' }, { $set: { document, documentType, vatCondition } })
        } catch (err) {
            // Ya hay otro cliente con ese documento
            if (err.code !== DUPLICATE_KEY) throw err
        }
    }
    const email = parseText(mailTo)
    // Con otro documento, la factura es para otra persona
    if (email) await customerModel.updateOne({ _id, cuit, document, email: { $in: ['', null] } }, { $set: { email } })
}

class CatalogService {
    static async all(type, organization, cuitId) {
        await CuitService.one(organization, cuitId)
        const items = await catalogs[type].model.find({ cuit: cuitId }).sort({ name: 1 }).collation(NAME_COLLATION).lean()
        return items.map(toItem)
    }

    static async create(type, organization, cuitId, data) {
        const { model, parse, duplicated } = catalogs[type]
        await CuitService.one(organization, cuitId)
        const item = await model.create({ ...parse(data), cuit: cuitId }).catch(rejectDuplicated(duplicated))
        return toItem(item.toJSON())
    }

    static async update(type, organization, cuitId, _id, data) {
        const { model, parse, duplicated, notFound } = catalogs[type]
        await CuitService.one(organization, cuitId)
        const item = await model.findOneAndUpdate({ _id, cuit: cuitId }, { $set: parse(data) }, { new: true })
            .catch(rejectDuplicated(duplicated))
        if (!item) throw new errors.NotFoundError(notFound)
        return toItem(item.toJSON())
    }

    static async remove(type, organization, cuitId, _id) {
        const { model, notFound, checkRemoval } = catalogs[type]
        await CuitService.one(organization, cuitId)
        await checkRemoval?.(cuitId, _id)
        const { deletedCount } = await model.deleteOne({ _id, cuit: cuitId })
        if (!deletedCount) throw new errors.NotFoundError(notFound)
    }

    // El CUIT ya se comprobó al emitir la factura. customerId es el cliente que se eligió de la lista, si se eligió uno
    static async saveFromInvoice(cuitId, invoice, customerId) {
        const customers = parseOrSkip(parseCustomer, {
            name: invoice.destinatary,
            documentType: String(invoice.destinataryDocumentType),
            document: String(invoice.destinataryDocument),
            vatCondition: Number(invoice.destinataryVatCondition),
            email: invoice.mailTo,
        })
        const products = invoice.items.flatMap(({ description, unitValue, iva }) =>
            parseOrSkip(parseProduct, { name: description, unitValue: Number(unitValue), iva: String(iva) }))

        // Primero: con el documento ya completo, no se agrega otro cliente
        await completeCustomer(cuitId, customerId, customers[0], invoice.mailTo)
        await insertMissing(customerModel, customers.map(({ document, ...customer }) => ({
            updateOne: { filter: { cuit: cuitId, document }, update: { $setOnInsert: customer }, upsert: true },
        })))
        await insertMissing(productModel, products.map(({ name, ...product }) => ({
            updateOne: { filter: { cuit: cuitId, name }, update: { $setOnInsert: product }, upsert: true, collation: NAME_COLLATION },
        })))
    }
}

export default CatalogService
