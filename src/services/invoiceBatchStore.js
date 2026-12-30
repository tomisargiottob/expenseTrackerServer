import invoiceBatchModel from '../models/invoicer/InvoiceBatch'
import { BATCH_STATUS, ITEM_STATUS } from '../constants/invoiceBatches'

const DUPLICATE_KEY = 11000
// Más que el paso más largo sin renovarla. Si el servidor se corta de golpe, es lo que tarda en retomarse
const LEASE = 5 * 60 * 1000

const SUMMARY_FIELDS = '-items.invoiceData -items.sale'

const getLease = () => new Date(Date.now() + LEASE)

export class BatchInProgressError extends Error {
    constructor() {
        super('Ya hay una carga en curso para este CUIT. Esperá a que termine o detenela.')
    }
}

// Las consultas a Mongo de las cargas de facturas
class InvoiceBatchStore {
    static async create(data) {
        try {
            await invoiceBatchModel.create({ ...data, activeCuit: data.cuit })
        } catch (err) {
            if (err.code === DUPLICATE_KEY) throw new BatchInProgressError()
            throw err
        }
    }

    // Sin los datos de las facturas: se consulta seguido y pueden ser muchas
    static async findCurrent(cuitId) {
        return invoiceBatchModel.findOne({ cuit: String(cuitId) }).sort({ createdAt: -1 }).select(SUMMARY_FIELDS).lean()
    }

    static async isActive(cuitId) {
        return Boolean(await invoiceBatchModel.exists({ activeCuit: String(cuitId) }))
    }

    // Cómo quedó cada factura, { [cargaId]: carga }. Sin los datos de las facturas
    static async findItems(ids) {
        if (!ids.length) return new Map()
        const batches = await invoiceBatchModel.find({ _id: { $in: ids } }).select(SUMMARY_FIELDS).lean()
        return new Map(batches.map((batch) => [String(batch._id), batch]))
    }

    static async requestStop(cuitId, _id) {
        await invoiceBatchModel.updateOne({ _id, activeCuit: String(cuitId) }, { stopRequested: true })
    }

    static async dismiss(cuitId, _id) {
        await invoiceBatchModel.updateOne({ _id, cuit: String(cuitId), finishedAt: { $exists: true } }, { dismissedAt: new Date() })
    }

    // La carga más vieja que nadie está emitiendo. runningIds son las que ya está emitiendo este proceso
    static async claim(workerId, runningIds) {
        return invoiceBatchModel.findOneAndUpdate(
            {
                _id: { $nin: runningIds },
                activeCuit: { $exists: true },
                $or: [{ lockedUntil: null }, { lockedUntil: { $lt: new Date() } }, { lockedBy: workerId }],
            },
            { lockedBy: workerId, lockedUntil: getLease(), status: BATCH_STATUS.RUNNING },
            { new: true, sort: { createdAt: 1 } },
        ).lean()
    }

    // null si la carga ya no es de este proceso o si se eliminó el CUIT
    static async renew(workerId, _id) {
        return invoiceBatchModel
            .findOneAndUpdate({ _id, lockedBy: workerId }, { lockedUntil: getLease() }, { new: true })
            .select('stopRequested')
            .lean()
    }

    // Devuelve si se guardó: false si la carga ya no es de este proceso
    static async updateItem(workerId, _id, itemId, changes) {
        const values = Object.entries(changes).map(([name, value]) => [`items.$.${name}`, value])
        const { matchedCount } = await invoiceBatchModel.updateOne(
            { _id, lockedBy: workerId, 'items._id': itemId },
            { $set: { ...Object.fromEntries(values), lockedUntil: getLease() } },
        )
        return Boolean(matchedCount)
    }

    static async finish(workerId, _id, { status, error }) {
        await invoiceBatchModel.updateOne(
            { _id, lockedBy: workerId },
            {
                $set: { status, finishedAt: new Date(), 'items.$[item].status': ITEM_STATUS.SKIPPED, ...(error && { error }) },
                $unset: { activeCuit: 1, lockedBy: 1, lockedUntil: 1 },
            },
            { arrayFilters: [{ 'item.status': ITEM_STATUS.QUEUED }] },
        )
    }

    // Para que el próximo proceso las retome sin esperar a que venzan
    static async release(workerId) {
        await invoiceBatchModel.updateMany({ lockedBy: workerId }, { $unset: { lockedBy: 1, lockedUntil: 1 } })
    }
}

export default InvoiceBatchStore
