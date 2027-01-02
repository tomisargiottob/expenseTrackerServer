import customerModel from '../models/invoicer/Customer'
import productModel from '../models/invoicer/Product'
import recurringInvoiceModel from '../models/invoicer/RecurringInvoice'
import runModel from '../models/invoicer/RecurringInvoiceRun'
import { OPEN_STATUSES, RUN_STATUS } from '../constants/recurringInvoices'

const DUPLICATE_KEY = 11000
const { TO_APPROVE, QUEUED, ISSUING, UNCONFIRMED, DISCARDED } = RUN_STATUS

const byId = (documents) => new Map(documents.map((document) => [String(document._id), document]))

// Las consultas a Mongo de las facturas recurrentes
class RecurringInvoiceStore {
    static async findCustomers(cuit, ids) {
        return byId(await customerModel.find({ cuit, _id: { $in: ids } }).lean())
    }

    static async findProducts(cuit, ids) {
        return ids.length ? byId(await productModel.find({ cuit, _id: { $in: ids } }).lean()) : new Map()
    }

    static async find(cuit) {
        return recurringInvoiceModel.find({ cuit }).sort({ createdAt: -1 }).lean()
    }

    static async findOne(cuit, _id) {
        return recurringInvoiceModel.findOne({ cuit, _id }).lean()
    }

    static async create(data) {
        return (await recurringInvoiceModel.create(data)).toObject()
    }

    // null si ya no existe
    static async update(cuit, _id, changes) {
        return recurringInvoiceModel.findOneAndUpdate({ cuit, _id }, { $set: changes }, { new: true }).lean()
    }

    static async remove(cuit, _id) {
        const { deletedCount } = await recurringInvoiceModel.deleteOne({ cuit, _id })
        if (deletedCount) {
            await runModel.updateMany(
                { cuit, recurringInvoice: _id, status: { $in: [TO_APPROVE, QUEUED] } },
                { status: DISCARDED, finishedAt: new Date() },
            )
        }
        return Boolean(deletedCount)
    }

    static async findDue(today) {
        return recurringInvoiceModel.find({ active: true, nextDate: { $lte: today } }).lean()
    }

    // Si la fecha cambió mientras tanto, vale la que eligió el usuario
    static async advance({ _id, nextDate }, next) {
        await recurringInvoiceModel.updateOne({ _id, nextDate }, { nextDate: next })
    }

    // Si la de esa fecha ya existe no hace nada: el servidor se cortó antes de avanzar a la siguiente
    static async createRun(data) {
        try {
            await runModel.create(data)
        } catch (err) {
            if (err.code !== DUPLICATE_KEY) throw err
        }
    }

    static async findOpenRuns(cuit) {
        return runModel.find({ cuit, status: { $in: OPEN_STATUSES } }).sort({ scheduledFor: 1, _id: 1 }).lean()
    }

    static async findRunsByStatus(...statuses) {
        return runModel.find({ status: { $in: statuses } }).sort({ scheduledFor: 1, _id: 1 }).lean()
    }

    static async findQueuedRuns(now) {
        return runModel.find({ status: QUEUED, $or: [{ retryAt: null }, { retryAt: { $lte: now } }] }).sort({ scheduledFor: 1, _id: 1 }).lean()
    }

    static async findRunsToApprove(since) {
        return runModel.find({ status: TO_APPROVE, scheduledFor: { $gte: since } }).sort({ scheduledFor: 1, _id: 1 }).lean()
    }

    // { [cuitId]: cantidad }
    static async countRunsToApprove(cuits) {
        const counts = await runModel.aggregate([
            { $match: { cuit: { $in: cuits }, status: TO_APPROVE } },
            { $group: { _id: '$cuit', count: { $sum: 1 } } },
        ])
        return Object.fromEntries(counts.map(({ _id, count }) => [_id, count]))
    }

    // Cambia una factura solo si sigue en alguno de esos estados. null si ya no
    static async updateRun(_id, statuses, changes, cuit) {
        return runModel.findOneAndUpdate({ _id, status: { $in: statuses }, ...(cuit && { cuit }) }, changes, { new: true }).lean()
    }

    // Reserva para una carga las que siguen en ese estado: dos pedidos a la vez no emiten la misma factura
    static async claim(cuit, ids, status, batch) {
        await runModel.updateMany(
            { cuit, _id: { $in: ids }, status },
            { $set: { status: ISSUING, batch, claimedAt: new Date(), automatic: status === QUEUED }, $unset: { reason: 1, retryAt: 1 } },
        )
        return runModel.find({ batch, status: ISSUING }).sort({ scheduledFor: 1, _id: 1 }).lean()
    }

    // Vuelven a como estaban. Solo si es seguro que la carga no se creó
    static async release(batch) {
        await runModel.updateMany({ batch, status: ISSUING, automatic: true }, { $set: { status: QUEUED }, $unset: { batch: 1, claimedAt: 1 } })
        await runModel.updateMany({ batch, status: ISSUING }, { $set: { status: TO_APPROVE }, $unset: { batch: 1, claimedAt: 1 } })
    }

    static async findInProgress() {
        return this.findRunsByStatus(ISSUING, UNCONFIRMED)
    }
}

export default RecurringInvoiceStore
