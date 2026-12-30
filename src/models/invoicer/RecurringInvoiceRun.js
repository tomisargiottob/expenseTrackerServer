import mongoose from 'mongoose'
import { RUN_STATUS } from '../../constants/recurringInvoices'

const RETENTION_SECONDS = 30 * 24 * 60 * 60

// La factura de una fecha de una recurrente, desde que llega el día hasta que se emite o se descarta
const recurringInvoiceRunSchema = new mongoose.Schema({
    organization: { type: String, required: true },
    cuit: { type: String, required: true, ref: 'Cuits' },
    recurringInvoice: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'RecurringInvoices' },
    customer: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'Customers' },
    scheduledFor: { type: Date, required: true },
    // Se emite sola. Deja de serlo cuando hace falta que la revise el usuario
    automatic: { type: Boolean, required: true },
    // Con los precios de ese día. La fecha se agrega al emitirla
    invoiceData: { type: mongoose.Schema.Types.Mixed, required: true },
    status: { type: String, enum: Object.values(RUN_STATUS), required: true },
    // Por qué hace falta aprobarla o por qué todavía no se emitió
    reason: String,
    // La carga que la está emitiendo. El _id de su ítem es el de este documento
    batch: { type: mongoose.Schema.Types.ObjectId },
    claimedAt: Date,
    // Hasta cuándo esperar para volver a intentarlo
    retryAt: Date,
    invoiceId: { type: mongoose.Schema.Types.ObjectId },
    mailAttempts: { type: Number, default: 0 },
    finishedAt: Date,
}, { timestamps: true })

// Impide generar dos veces la misma fecha
recurringInvoiceRunSchema.index({ recurringInvoice: 1, scheduledFor: 1 }, { unique: true })
recurringInvoiceRunSchema.index({ cuit: 1, status: 1 })
recurringInvoiceRunSchema.index({ status: 1 })
// Los datos de los clientes ya están en las facturas
recurringInvoiceRunSchema.index({ finishedAt: 1 }, { expireAfterSeconds: RETENTION_SECONDS })

const recurringInvoiceRunModel = mongoose.model('RecurringInvoiceRuns', recurringInvoiceRunSchema)

export default recurringInvoiceRunModel
