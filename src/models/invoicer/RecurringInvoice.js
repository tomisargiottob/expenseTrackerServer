import mongoose from 'mongoose'
import { SCHEDULE_UNIT } from '../../constants/recurringInvoices'

const itemSchema = new mongoose.Schema({
    // Con un producto, se usan el nombre, el precio y el IVA que tenga ese día. Los de acá valen si se elimina
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Products' },
    description: { type: String, required: true },
    units: { type: Number, required: true },
    unitValue: { type: Number, required: true },
    iva: { type: String, required: true },
}, { _id: false })

const scheduleSchema = new mongoose.Schema({
    unit: { type: String, enum: Object.values(SCHEDULE_UNIT), required: true },
    interval: { type: Number, required: true },
    // Uno de los dos, según la unidad. El domingo es 0
    weekday: Number,
    monthDay: Number,
}, { _id: false })

// Una factura que se repite. Ver services/recurringInvoiceScheduler.js
const recurringInvoiceSchema = new mongoose.Schema({
    organization: { type: String, required: true },
    cuit: { type: String, required: true, ref: 'Cuits' },
    // Sus datos se leen en cada fecha. No se puede eliminar mientras tenga recurrentes
    customer: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'Customers' },
    invoiceType: { type: String, required: true },
    items: { type: [itemSchema], required: true },
    schedule: { type: scheduleSchema, required: true },
    nextDate: { type: Date, required: true },
    // Se emite sola. Si no, queda para aprobar
    automatic: { type: Boolean, required: true },
    // Vacío, no se envía
    mailTo: String,
    // Se agrega a la nota al pie del CUIT. Ver invoicePdf.js
    footerNote: String,
    mailMessage: String,
    active: { type: Boolean, default: true },
}, { timestamps: true })

recurringInvoiceSchema.index({ cuit: 1, customer: 1 })
recurringInvoiceSchema.index({ active: 1, nextDate: 1 })

const recurringInvoiceModel = mongoose.model('RecurringInvoices', recurringInvoiceSchema)

export default recurringInvoiceModel
