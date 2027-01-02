import errors from 'common-errors'
import mongoose from 'mongoose'
import { BatchInProgressError } from '../../services/invoiceBatchStore'
import invoiceBatchWorker from '../../services/invoiceBatchWorker'
import RecurringInvoiceService from '../../services/recurringInvoiceService'
import { handle } from './sales'

const checkId = (id, message) => {
    if (!mongoose.isValidObjectId(id)) throw new errors.NotFoundError(message)
    return id
}

const getRecurringId = ({ params }) => checkId(params.recurringId, 'La factura recurrente no existe')
const getRunId = ({ params }) => checkId(params.runId, 'La factura no existe')

class RecurringInvoiceController {
    static getAll = handle(async (req, res) => {
        res.status(200).json(await RecurringInvoiceService.all(res.locals.user.organization, req.params.id))
    }, 'No se pudieron obtener las facturas recurrentes')

    static create = handle(async (req, res) => {
        await RecurringInvoiceService.create(res.locals.user.organization, req.params.id, req.body)
        res.status(201).json({})
    }, 'No se pudo guardar la factura recurrente. Volvé a intentarlo.')

    static update = handle(async (req, res) => {
        await RecurringInvoiceService.update(res.locals.user.organization, req.params.id, getRecurringId(req), req.body)
        res.status(200).json({})
    }, 'No se pudo guardar la factura recurrente. Volvé a intentarlo.')

    static setActive = handle(async (req, res) => {
        await RecurringInvoiceService.setActive(res.locals.user.organization, req.params.id, getRecurringId(req), req.body.active)
        res.status(200).json({})
    }, 'No se pudo cambiar la factura recurrente. Volvé a intentarlo.')

    static remove = handle(async (req, res) => {
        await RecurringInvoiceService.remove(res.locals.user.organization, req.params.id, getRecurringId(req))
        res.status(204).end()
    }, 'No se pudo eliminar la factura recurrente. Volvé a intentarlo.')

    static updateRun = handle(async (req, res) => {
        await RecurringInvoiceService.updateRun(res.locals.user.organization, req.params.id, getRunId(req), req.body)
        res.status(200).json({})
    }, 'No se pudo guardar la factura. Volvé a intentarlo.')

    static discardRun = handle(async (req, res) => {
        await RecurringInvoiceService.discardRun(res.locals.user.organization, req.params.id, getRunId(req))
        res.status(200).json({})
    }, 'No se pudo descartar la factura. Volvé a intentarlo.')

    static approve = handle(async (req, res) => {
        try {
            const batch = await RecurringInvoiceService.approve(res.locals.user, req.params.id, req.body.ids)
            invoiceBatchWorker.wake()
            res.status(202).json({ batch })
        } catch (err) {
            if (!(err instanceof BatchInProgressError)) throw err
            res.status(409).json({ message: err.message })
        }
    }, 'No se pudieron aprobar las facturas. Volvé a intentarlo.')
}

export default RecurringInvoiceController
