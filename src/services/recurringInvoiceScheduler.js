import { RUN_STATUS } from '../constants/recurringInvoices'
import { ITEM_STATUS } from '../constants/invoiceBatches'
import cuitModel from '../models/invoicer/Cuit'
import invoiceModel from '../models/invoicer/Invoice'
import organizationModel from '../models/Organization'
import userModel from '../models/User'
import { getArgentineHour, toArgentineDay } from '../utils/dates'
import { getNextDate } from '../utils/schedule'
import InvoiceBatchStore, { BatchInProgressError } from './invoiceBatchStore'
import invoiceBatchWorker from './invoiceBatchWorker'
import InvoiceDeliveryService from './invoiceDeliveryService'
import { getInvoiceTotals } from './invoicePdf'
import MailService from './mailingService'
import PaymentService from './paymentService/paymentService'
import { issueRuns, withCustomer } from './recurringInvoiceIssuer'
import RecurringInvoiceService from './recurringInvoiceService'
import RecurringInvoiceStore from './recurringInvoiceStore'

const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE
const CHECK_INTERVAL = MINUTE
// Para no mandar correos a los clientes a la madrugada
const START_HOUR = 8
const RETRY_DELAY = 30 * MINUTE
const MAX_RETRY_TIME = DAY
// Más de lo que se tarda en crear la carga después de reservar las facturas
const CLAIM_TIMEOUT = 5 * MINUTE
const MAX_MAIL_ATTEMPTS = 3
const NOTICE_TIME = 7 * DAY
const { TO_APPROVE, QUEUED, ISSUING, UNCONFIRMED, ISSUED } = RUN_STATUS

const mailService = new MailService()
const paymentService = new PaymentService()

const groupBy = (items, getKey) => items.reduce((groups, item) => {
    const key = getKey(item)
    return groups.set(key, [...(groups.get(key) || []), item])
}, new Map())

// Un error en una no frena a las demás
const forEachSafely = async (items, description, task) => {
    for (const item of items) {
        try {
            await task(item)
        } catch (err) {
            console.error(`No se pudo ${description}: ${err.message}`)
        }
    }
}

// Genera las facturas recurrentes en su fecha y sigue cada una hasta que se emite.
// Las emite services/invoiceBatchWorker.js, igual que a las cargas masivas
export class RecurringInvoiceScheduler {
    start() {
        this.timer = setInterval(() => this.check(), CHECK_INTERVAL)
        // Para no mostrarlas como en curso hasta la próxima revisión
        invoiceBatchWorker.onRunEnd = () => this.check()
        this.check()
    }

    async close() {
        this.closing = true
        clearInterval(this.timer)
        await this.checking
    }

    // Si la revisión anterior no terminó, espera a la próxima
    async check(now = new Date()) {
        if (this.checking || this.closing) return
        this.checking = this.run(now)
        await this.checking
        this.checking = undefined
    }

    async run(now) {
        const steps = [() => this.settle(now)]
        if (getArgentineHour(now) >= START_HOUR) {
            // El aviso va último, para incluir las de hoy
            steps.push(() => this.createRuns(now), () => this.issue(now), () => this.notify(now))
        }
        await forEachSafely(steps, 'completar un paso de las facturas recurrentes', (step) => !this.closing && step())
    }

    // Cómo quedaron las que se mandaron a emitir
    async settle(now) {
        const runs = await RecurringInvoiceStore.findInProgress()
        const batches = await InvoiceBatchStore.findItems(runs.filter(({ status }) => status === ISSUING).map(({ batch }) => batch))
        await forEachSafely(runs, 'actualizar una factura recurrente', (run) =>
            (run.status === UNCONFIRMED ? this.settleUnconfirmed(run) : this.settleIssuing(run, batches.get(String(run.batch)), now)))
    }

    async settleIssuing(run, batch, now) {
        if (!batch) {
            if (now - run.claimedAt < CLAIM_TIMEOUT) return
            await this.sendToApproval(run, 'Se interrumpió antes de emitirla. Revisá que no esté en la lista de facturas y aprobala')
            return
        }
        const item = batch.items.find(({ _id }) => String(_id) === String(run._id))
        if (item?.status === ITEM_STATUS.PROCESSED) await this.finish(run, item.invoiceId)
        else if (item?.status === ITEM_STATUS.REJECTED) await this.sendToApproval(run, item.reason)
        else if (item?.status === ITEM_STATUS.PENDING) {
            await RecurringInvoiceStore.updateRun(run._id, [ISSUING], { status: UNCONFIRMED, invoiceId: item.invoiceId, reason: item.reason })
        } else if (item?.status === ITEM_STATUS.SKIPPED) {
            const canRetry = run.automatic && batch.error && now - run.createdAt < MAX_RETRY_TIME
            if (canRetry) {
                await RecurringInvoiceStore.updateRun(run._id, [ISSUING], {
                    status: QUEUED, reason: batch.error, retryAt: new Date(now.getTime() + RETRY_DELAY),
                })
            } else {
                await this.sendToApproval(run, batch.error || 'Detuviste la emisión')
            }
        }
    }

    // Hasta que el usuario la verifique
    async settleUnconfirmed(run) {
        const invoice = await invoiceModel.findOne({ _id: run.invoiceId })
        if (invoice?.status === 'PROCESSED') await this.finish(run, run.invoiceId)
        if (invoice?.status === 'REJECTED') await this.sendToApproval(run, invoice.reason)
    }

    async sendToApproval({ _id, status }, reason) {
        await RecurringInvoiceStore.updateRun(_id, [status], { status: TO_APPROVE, automatic: false, reason })
    }

    // Ya se emitió: si no se puede enviar, queda como no enviada en la factura
    async finish(run, invoiceId) {
        const { mailTo } = run.invoiceData
        if (mailTo && run.mailAttempts < MAX_MAIL_ATTEMPTS) {
            try {
                const invoice = await invoiceModel.findOne({ _id: invoiceId })
                if (!invoice.mailSentAt) await InvoiceDeliveryService.sendByEmail(run.organization, run.cuit, invoiceId, mailTo)
            } catch (err) {
                console.error(`No se pudo enviar la factura recurrente ${invoiceId}: ${err.message}`)
                await RecurringInvoiceStore.updateRun(run._id, [run.status], { mailAttempts: run.mailAttempts + 1 })
                return
            }
        }
        await RecurringInvoiceStore.updateRun(run._id, [run.status], { status: ISSUED, invoiceId, finishedAt: new Date() })
    }

    // Primero la factura y después la fecha siguiente: si se corta en el medio, el índice único impide repetirla
    async createRuns(now) {
        const today = toArgentineDay(now)
        await forEachSafely(await RecurringInvoiceStore.findDue(today), 'generar una factura recurrente', async (recurring) => {
            let { nextDate } = recurring
            while (nextDate <= today) {
                const following = getNextDate(recurring.schedule, nextDate)
                await RecurringInvoiceService.createRun({ ...recurring, nextDate })
                await RecurringInvoiceStore.advance({ _id: recurring._id, nextDate }, following)
                nextDate = following
            }
        })
    }

    async issue(now) {
        const cuits = [...groupBy(await RecurringInvoiceStore.findQueuedRuns(now), ({ cuit }) => cuit).values()]
        await forEachSafely(cuits, 'emitir las facturas recurrentes de un CUIT', async (runs) => {
            const [{ cuit, organization }] = runs
            if (await InvoiceBatchStore.isActive(cuit)) return
            if (!await paymentService.isActive(organization)) {
                for (const run of runs) await this.sendToApproval(run, 'Tu suscripción no está activa. Activala desde el perfil y aprobá la factura')
                return
            }
            try {
                await issueRuns({ cuit, organization }, runs.map(({ _id }) => _id), QUEUED)
            } catch (err) {
                // Empezó otra carga recién: quedan para la próxima revisión
                if (!(err instanceof BatchInProgressError)) throw err
            }
        })
        invoiceBatchWorker.wake()
    }

    // Un correo por día a cada cuenta, solo si tiene facturas para aprobar
    async notify(now) {
        const today = toArgentineDay(now)
        const runs = await RecurringInvoiceStore.findRunsToApprove(new Date(today - NOTICE_TIME))
        await forEachSafely([...groupBy(runs, ({ organization }) => organization)], 'avisar que hay facturas para aprobar', async ([organization, pending]) => {
            // Se marca antes de enviar, para no repetirlo. Si falla, las que sigan pendientes van en el de mañana
            const previous = await organizationModel.findOneAndUpdate(
                { _id: organization, $or: [{ approvalNoticeSentOn: null }, { approvalNoticeSentOn: { $lt: today } }] },
                { approvalNoticeSentOn: today },
            )
            if (!previous) return
            const users = await userModel.find({ organization })
            await mailService.sendInvoicesToApprove({ to: users.map(({ email }) => email), cuits: await this.getNotice(pending) })
        })
    }

    async getNotice(runs) {
        const byCuit = groupBy(runs, ({ cuit }) => cuit)
        const cuits = await cuitModel.find({ _id: { $in: [...byCuit.keys()] } }).select('fullname cuit vat').lean()
        return Promise.all(cuits.map(async (cuit) => {
            const pending = byCuit.get(String(cuit._id))
            const customers = await RecurringInvoiceStore.findCustomers(String(cuit._id), pending.map(({ customer }) => customer))
            return {
                fullname: cuit.fullname,
                cuit: cuit.cuit,
                invoices: pending.map(({ invoiceData, customer, scheduledFor }) => ({
                    destinatary: withCustomer(invoiceData, customers.get(String(customer))).destinatary,
                    scheduledFor,
                    total: getInvoiceTotals(invoiceData, cuit).total,
                })),
            }
        }))
    }
}

export default new RecurringInvoiceScheduler()
