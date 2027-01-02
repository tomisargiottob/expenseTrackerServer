import mongoose from 'mongoose'
import { BATCH_SOURCE, BATCH_STATUS, ITEM_STATUS } from '../../constants/invoiceBatches'

const RETENTION_SECONDS = 30 * 24 * 60 * 60

const saleSchema = new mongoose.Schema({ channel: String, accountId: String, orderId: String }, { _id: false })

const itemSchema = new mongoose.Schema({
    // Cómo la reconoce el usuario: la fila de la planilla o la venta
    label: { type: String, required: true },
    // Una de las dos. Los datos de una venta se le piden al canal recién al facturarla
    invoiceData: { type: mongoose.Schema.Types.Mixed },
    sale: { type: saleSchema },
    status: { type: String, enum: Object.values(ITEM_STATUS), default: ITEM_STATUS.QUEUED },
    // Se guarda antes de emitir: si el servidor se corta, dice cuál es la factura que quedó a medias
    invoiceId: { type: mongoose.Schema.Types.ObjectId },
    // AFIP no respondió y estamos esperando para preguntarle si la emitió
    verifying: { type: Boolean },
    reason: { type: String },
})

// Facturas que se emiten de a una en segundo plano. Ver services/invoiceBatchWorker.js
const invoiceBatchSchema = new mongoose.Schema({
    organization: { type: String, required: true },
    cuit: { type: String, required: true, ref: 'Cuits' },
    createdBy: { type: String },
    source: { type: String, enum: Object.values(BATCH_SOURCE), required: true },
    saveToCatalog: { type: Boolean, default: false },
    // El día en que se pidió: es la fecha de las ventas, aunque se terminen de emitir después de medianoche
    date: { type: Date, required: true },
    status: { type: String, enum: Object.values(BATCH_STATUS), default: BATCH_STATUS.QUEUED },
    stopRequested: { type: Boolean, default: false },
    // Por qué no se pudo seguir
    error: { type: String },
    items: [itemSchema],
    // El CUIT mientras la carga está en curso. Impide que un CUIT tenga dos a la vez. Se quita al terminar
    activeCuit: { type: String, index: { unique: true, sparse: true } },
    // El proceso que la está emitiendo y hasta cuándo. Impide que dos procesos emitan la misma
    lockedBy: { type: String },
    lockedUntil: { type: Date },
    finishedAt: { type: Date },
    dismissedAt: { type: Date },
}, { timestamps: true })

invoiceBatchSchema.index({ cuit: 1, createdAt: -1 })
// Los datos de los clientes ya están en las facturas
invoiceBatchSchema.index({ finishedAt: 1 }, { expireAfterSeconds: RETENTION_SECONDS })

const invoiceBatchModel = mongoose.model('InvoiceBatches', invoiceBatchSchema)

export default invoiceBatchModel
