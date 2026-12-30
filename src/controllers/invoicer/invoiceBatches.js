import errors from 'common-errors'
import mongoose from 'mongoose'
import InvoiceBatchService from '../../services/invoiceBatchService'
import { BatchInProgressError } from '../../services/invoiceBatchStore'
import invoiceBatchWorker from '../../services/invoiceBatchWorker'
import { handle } from './sales'

const checkBatchId = ({ batchId }) => {
    if (!mongoose.isValidObjectId(batchId)) throw new errors.NotFoundError('La carga no existe')
}

class InvoiceBatchController {
    static create = handle(async (req, res) => {
        try {
            const batch = await InvoiceBatchService.create(req.params.id, res.locals.user, req.body)
            invoiceBatchWorker.wake()
            res.status(202).json({ batch })
        } catch (err) {
            if (!(err instanceof BatchInProgressError)) throw err
            res.status(409).json({ message: err.message })
        }
    }, 'No se pudieron crear las facturas. Volvé a intentarlo.')

    static getCurrent = handle(async (req, res) => {
        res.status(200).json({ batch: await InvoiceBatchService.getCurrent(req.params.id, res.locals.user.organization) })
    }, 'No se pudo consultar el avance de las facturas')

    static stop = handle(async (req, res) => {
        checkBatchId(req.params)
        const batch = await InvoiceBatchService.stop(req.params.id, res.locals.user.organization, req.params.batchId)
        res.status(200).json({ batch })
    }, 'No se pudo detener la carga. Volvé a intentarlo.')

    static dismiss = handle(async (req, res) => {
        checkBatchId(req.params)
        await InvoiceBatchService.dismiss(req.params.id, res.locals.user.organization, req.params.batchId)
        res.status(200).json({})
    }, 'No se pudo cerrar el resumen. Volvé a intentarlo.')
}

export default InvoiceBatchController
