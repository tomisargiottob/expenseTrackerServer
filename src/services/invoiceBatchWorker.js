import { randomUUID } from 'crypto'
import errors from 'common-errors'
import mongoose from 'mongoose'
import { BATCH_SOURCE, BATCH_STATUS, ITEM_STATUS } from '../constants/invoiceBatches'
import invoiceModel from '../models/invoicer/Invoice'
import { sleep } from '../utils/concurrency'
import { withCuitLock } from '../utils/keyedLock'
import AFIPService, { VERIFICATION_DELAY } from './AFIPService'
import CatalogService from './catalogService'
import InvoiceBatchStore from './invoiceBatchStore'
import SalesService from './sales/salesService'

const CHECK_INTERVAL = 15 * 1000
// Cada una espera a AFIP casi todo el tiempo, pero el servidor tiene poca memoria
const MAX_PARALLEL_BATCHES = 3
const MAX_CONNECTION_ATTEMPTS = 3
const RETRY_DELAY = 30 * 1000
// Solo se vuelve a emitir cuando AFIP confirmó que no la había recibido
const MAX_ISSUE_ATTEMPTS = 2
const { QUEUED, PROCESSING, PROCESSED, REJECTED, PENDING } = ITEM_STATUS

// common-errors antepone "Not Found:" al mensaje. entity_name es el texto original
const getMessage = (err) => (err instanceof errors.NotFoundError ? err.entity_name : err.message)

// AFIP no contesta: no es un problema de esta factura
class ConnectionError extends Error {}
// No tiene sentido seguir con las demás. outcome es cómo queda la factura en curso
class BatchError extends Error {
    constructor(message, outcome) {
        super(message)
        this.outcome = outcome
    }
}
// El proceso se está cerrando, o la carga pasó a otro. No se toca nada más: la retoma el que siga
class InterruptedError extends Error {}

export class InvoiceBatchWorker {
    constructor({ afipService = new AFIPService(), store = InvoiceBatchStore, wait = sleep } = {}) {
        this.id = randomUUID()
        this.afipService = afipService
        this.store = store
        this.wait = wait
        this.running = new Map()
        this.issuing = new Set()
        this.started = false
        this.closing = false
        // Avisa que se dejó de procesar una carga
        this.onRunEnd = () => {}
    }

    start() {
        this.started = true
        this.timer = setInterval(() => this.wake(), CHECK_INTERVAL)
        this.wake()
    }

    // Deja terminar la factura que se está emitiendo
    async close() {
        this.closing = true
        clearInterval(this.timer)
        await Promise.allSettled([...this.issuing])
        await this.store.release(this.id)
    }

    // Toma las cargas que están esperando. Se llama también al crear una, para no esperar al próximo control
    async wake() {
        if (!this.started || this.claiming) return
        this.claiming = true
        try {
            while (!this.closing && this.running.size < MAX_PARALLEL_BATCHES) {
                const batch = await this.store.claim(this.id, [...this.running.values()])
                if (!batch) break
                const key = String(batch._id)
                this.running.set(key, batch._id)
                this.run(batch)
                    // Si falló Mongo, se retoma en el próximo control
                    .catch((err) => console.error(`Se interrumpió la carga ${key}: ${err.message}`))
                    .finally(() => {
                        this.running.delete(key)
                        this.onRunEnd()
                    })
            }
        } catch (err) {
            console.error(`No se pudieron buscar las cargas de facturas: ${err.message}`)
        } finally {
            this.claiming = false
        }
    }

    async run(batch) {
        try {
            for (const item of batch.items) {
                if (![QUEUED, PROCESSING].includes(item.status)) continue
                const stopRequested = await this.renew(batch)
                if (stopRequested && item.status === QUEUED) break
                const outcome = await this.processItem(batch, item, stopRequested)
                await this.saveItem(batch, item, outcome)
                if (outcome.status === PROCESSED) await this.saveToCatalog(batch, item)
            }
        } catch (err) {
            if (err instanceof InterruptedError) return
            if (!(err instanceof BatchError)) throw err
            const current = batch.items.find(({ status }) => status === PROCESSING)
            if (current) await this.saveItem(batch, current, err.outcome)
            await this.store.finish(this.id, batch._id, { status: BATCH_STATUS.STOPPED, error: err.message })
            return
        }
        const isIncomplete = batch.items.some(({ status }) => status === QUEUED)
        await this.store.finish(this.id, batch._id, { status: isIncomplete ? BATCH_STATUS.STOPPED : BATCH_STATUS.FINISHED })
    }

    // Conserva la carga y devuelve si el usuario pidió detenerla
    async renew(batch) {
        const current = await this.store.renew(this.id, batch._id)
        if (this.closing || !current) throw new InterruptedError()
        return Boolean(current.stopRequested)
    }

    async saveItem(batch, item, changes) {
        if (!await this.store.updateItem(this.id, batch._id, item._id, changes)) throw new InterruptedError()
        Object.assign(item, changes)
    }

    async pause(batch, milliseconds) {
        await this.wait(milliseconds)
        await this.renew(batch)
    }

    // Emite una factura y devuelve cómo quedó
    async processItem(batch, item, stopRequested) {
        if (item.status === PROCESSING) {
            // El servidor se cortó mientras la emitía
            const outcome = await this.getOutcome(batch, item)
            if (outcome) return outcome
            if (stopRequested) return { status: QUEUED }
        }
        for (let attempt = 1; attempt <= MAX_ISSUE_ATTEMPTS; attempt += 1) {
            await this.saveItem(batch, item, { status: PROCESSING, invoiceId: new mongoose.Types.ObjectId(), verifying: false })
            let error
            try {
                await this.issue(batch, item)
                return { status: PROCESSED, verifying: false }
            } catch (err) {
                if (err instanceof BatchError || err instanceof InterruptedError) throw err
                error = err
            }
            const outcome = await this.getOutcome(batch, item, error)
            if (outcome) return outcome
        }
        return { status: REJECTED, reason: 'AFIP no recibió la factura', verifying: false }
    }

    // close espera a las que están en curso
    async track(promise) {
        this.issuing.add(promise)
        try {
            return await promise
        } finally {
            this.issuing.delete(promise)
        }
    }

    async issue(batch, { sale, invoiceData: savedData, invoiceId }) {
        const invoiceData = sale
            ? { ...await SalesService.getSaleInvoiceData(batch.cuit, batch.organization, sale), date: batch.date }
            : savedData
        for (let attempt = 1; ; attempt += 1) {
            try {
                return await this.track(withCuitLock(batch.cuit, () => this.issueWithNextNumber(batch, invoiceData, invoiceId)))
            } catch (err) {
                if (!(err instanceof ConnectionError)) throw err
                if (attempt === MAX_CONNECTION_ATTEMPTS) throw new BatchError(err.message, { status: QUEUED })
            }
            // Fuera del turno del CUIT, para no demorar una factura que se esté haciendo a mano
            await this.pause(batch, RETRY_DELAY)
        }
    }

    async issueWithNextNumber({ cuit, organization, source }, invoiceData, invoiceId) {
        if (this.closing) throw new InterruptedError()
        const number = await this.getNextNumber(cuit, organization, invoiceData.invoiceType)
        await this.afipService.createAFIPInvoice(cuit, organization, {
            // De una venta, el origen es su canal: lo indica createAFIPInvoice
            ...invoiceData, _id: invoiceId, number, status: 'PENDING', version: 'v2', origin: source === BATCH_SOURCE.SALES ? undefined : source,
        })
    }

    async getNextNumber(cuit, organization, invoiceType) {
        let number
        try {
            number = await this.afipService.getNextInvoiceNumber(cuit, organization, invoiceType)
        } catch (err) {
            // Falta la delegación o ya no está el CUIT: volver a intentarlo no lo cambia
            if (err instanceof errors.ValidationError || err instanceof errors.NotFoundError) {
                throw new BatchError(getMessage(err), { status: QUEUED })
            }
            throw new ConnectionError(err.message)
        }
        if (!Number.isInteger(number)) throw new ConnectionError('AFIP no respondió el número de factura. Volvé a intentarlo más tarde')
        return number
    }

    // Cómo quedó la factura, según lo que se llegó a guardar. null si hay que emitirla: es seguro que AFIP no la tiene
    async getOutcome(batch, { _id, invoiceId }, error) {
        const invoice = await invoiceModel.findOne({ _id: invoiceId })
        if (!invoice) return error ? { status: REJECTED, reason: getMessage(error), verifying: false } : null
        if (invoice.status === 'PROCESSED') return { status: PROCESSED, verifying: false }
        if (invoice.status === 'REJECTED') return { status: REJECTED, reason: invoice.reason, verifying: false }

        // Se cortó la conexión antes de la respuesta. Hasta saber si se emitió no se puede seguir con el número siguiente
        await this.saveItem(batch, { _id }, { verifying: true })
        await this.pause(batch, Math.max(0, new Date(invoice.createdAt).getTime() + VERIFICATION_DELAY - Date.now()) + 1000)
        const status = await this.verify(batch, invoiceId)
        return status === 'PROCESSED' ? { status: PROCESSED, verifying: false } : null
    }

    async verify(batch, invoiceId) {
        for (let attempt = 1; ; attempt += 1) {
            try {
                return await this.afipService.verifyInvoice(batch.cuit, batch.organization, invoiceId)
            } catch (err) {
                if (attempt === MAX_CONNECTION_ATTEMPTS) {
                    throw new BatchError(
                        'Se cortó la conexión con AFIP y no sabemos si se emitió la última factura. Verificala antes de volver a cargar las que faltan.',
                        { status: PENDING, reason: 'No sabemos si AFIP la emitió. Verificala desde la lista de facturas', verifying: false },
                    )
                }
                console.error(`No se pudo verificar la factura ${invoiceId}: ${err.message}`)
            }
            await this.pause(batch, RETRY_DELAY)
        }
    }

    async saveToCatalog(batch, { invoiceData }) {
        if (!batch.saveToCatalog || !invoiceData) return
        try {
            await CatalogService.saveFromInvoice(batch.cuit, invoiceData)
        } catch (err) {
            console.error(`No se pudieron guardar el cliente y los productos: ${err.message}`)
        }
    }
}

export default new InvoiceBatchWorker()
