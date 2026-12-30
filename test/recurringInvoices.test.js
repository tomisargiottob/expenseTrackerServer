import test from 'node:test'
import assert from 'node:assert/strict'
import errors from 'common-errors'

process.env.MAIL_FROM = 'no-responder@ejemplo.com'
process.env.MERCADOPAGO_ACCESS_TOKEN = 'test'

const { default: nodemailer } = await import('nodemailer')
let mails
nodemailer.createTransport = () => ({ sendMail: async (mail) => { mails.push(mail) } })

const { default: cuitModel } = await import('../src/models/invoicer/Cuit')
const { default: invoiceModel } = await import('../src/models/invoicer/Invoice')
const { default: organizationModel } = await import('../src/models/Organization')
const { default: userModel } = await import('../src/models/User')
const { default: CuitService } = await import('../src/services/cuitService')
const { default: InvoiceBatchStore, BatchInProgressError } = await import('../src/services/invoiceBatchStore')
const { default: InvoiceDeliveryService } = await import('../src/services/invoiceDeliveryService')
const { default: PaymentService } = await import('../src/services/paymentService/paymentService')
const { default: RecurringInvoiceService } = await import('../src/services/recurringInvoiceService')
const { default: RecurringInvoiceStore } = await import('../src/services/recurringInvoiceStore')
const { RecurringInvoiceScheduler } = await import('../src/services/recurringInvoiceScheduler')

const CUIT = '64b0000000000000000000c1'
const ANA = '64b0000000000000000000a1'
const EMPRESA = '64b0000000000000000000a2'
const ABONO = '64b0000000000000000000b1'
const MINUTE = 60 * 1000
const user = { _id: 'user', organization: 'org' }

let recurrings
let runs
let batches
let customers
let products
let invoices
let subscribed
let sent
let mailFails
let noticeSentOn
let registerType

const today = () => new Date(new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' }))
// Las 10 de Argentina, de hoy o de otro día
const at = (days = 0, minutes = 0) => new Date(today().getTime() + days * 24 * 60 * MINUTE + (13 * 60 + minutes) * MINUTE)
const inDays = (days) => new Date(today().getTime() + days * 24 * 60 * MINUTE)

const setup = () => {
    recurrings = []
    runs = []
    batches = []
    invoices = {}
    subscribed = true
    sent = []
    mails = []
    mailFails = false
    noticeSentOn = undefined
    registerType = 'MONOTRIBUTO'
    customers = new Map([
        [ANA, { _id: ANA, name: 'Ana', documentType: '96', document: '30111222', vatCondition: 5, email: 'ana@ejemplo.com' }],
        [EMPRESA, { _id: EMPRESA, name: 'Empresa', documentType: '80', document: '30111111118', vatCondition: 1 }],
    ])
    products = new Map([[ABONO, { _id: ABONO, name: 'Abono', unitValue: 1000, iva: '21' }]])
}

// Las colecciones en memoria, en lugar de Mongo
const pick = (map, ids) => new Map([...map].filter(([id]) => ids.map(String).includes(id)))
const copy = (item) => ({ ...item })
Object.assign(RecurringInvoiceStore, {
    findCustomers: async (cuit, ids) => pick(customers, ids),
    findProducts: async (cuit, ids) => pick(products, ids),
    find: async () => recurrings.map(copy),
    findOne: async (cuit, _id) => recurrings.find((item) => item._id === _id),
    create: async (data) => { recurrings.push({ active: true, ...data, _id: `recurring${recurrings.length}` }) },
    update: async (cuit, _id, changes) => {
        const found = recurrings.find((item) => item._id === _id)
        return found ? Object.assign(found, changes) : null
    },
    findDue: async (date) => recurrings.filter(({ active, nextDate }) => active && nextDate <= date).map(copy),
    advance: async ({ _id, nextDate }, next) => {
        const found = recurrings.find((item) => item._id === _id && item.nextDate.getTime() === nextDate.getTime())
        if (found) found.nextDate = next
    },
    createRun: async (data) => {
        const isRepeated = runs.some((run) => run.recurringInvoice === data.recurringInvoice && run.scheduledFor.getTime() === data.scheduledFor.getTime())
        if (!isRepeated) runs.push({ mailAttempts: 0, createdAt: at(), ...data, _id: `64b000000000000000000${String(runs.length).padStart(3, '0')}` })
    },
    findOpenRuns: async () => runs.filter(({ status }) => !['ISSUED', 'DISCARDED'].includes(status)).map(copy),
    findRunsByStatus: async (...statuses) => runs.filter(({ status }) => statuses.includes(status)).map(copy),
    findQueuedRuns: async (now) => runs.filter(({ status, retryAt }) => status === 'QUEUED' && !(retryAt > now)).map(copy),
    findRunsToApprove: async (since) => runs.filter(({ status, scheduledFor }) => status === 'TO_APPROVE' && scheduledFor >= since).map(copy),
    updateRun: async (_id, statuses, changes) => {
        const run = runs.find((item) => item._id === _id && statuses.includes(item.status))
        return run ? Object.assign(run, changes) : null
    },
    claim: async (cuit, ids, status, batch) => {
        const claimed = runs.filter((run) => ids.includes(run._id) && run.status === status)
        claimed.forEach((run) => Object.assign(run, { status: 'ISSUING', batch, claimedAt: at(), automatic: status === 'QUEUED' }))
        return claimed.map(copy)
    },
    release: async (batch) => runs.filter((run) => run.batch === batch).forEach((run) => {
        Object.assign(run, { status: run.automatic ? 'QUEUED' : 'TO_APPROVE', batch: undefined })
    }),
})
Object.assign(InvoiceBatchStore, {
    isActive: async () => batches.some(({ active }) => active),
    create: async (data) => {
        if (await InvoiceBatchStore.isActive()) throw new BatchInProgressError()
        batches.push({ ...data, active: true, status: 'RUNNING', items: data.items.map((item) => ({ ...item, status: 'QUEUED' })) })
    },
    findItems: async (ids) => new Map(batches.filter(({ _id }) => ids.map(String).includes(String(_id))).map((batch) => [String(batch._id), batch])),
    findCurrent: async () => batches[batches.length - 1],
})
const lean = (result) => ({ select: () => ({ lean: async () => result }) })
cuitModel.find = () => lean([{ _id: CUIT, fullname: 'Estudio', cuit: '20-11111111-2', vat: 21 }])
invoiceModel.findOne = async ({ _id }) => invoices[_id] || null
userModel.find = async () => [{ email: 'uno@ejemplo.com' }, { email: 'dos@ejemplo.com' }]
organizationModel.findOneAndUpdate = async (filter, { approvalNoticeSentOn }) => {
    if (noticeSentOn >= approvalNoticeSentOn) return null
    noticeSentOn = approvalNoticeSentOn
    return {}
}
PaymentService.prototype.isActive = async () => subscribed
CuitService.one = async (organization, id) => {
    if (organization !== 'org') throw new errors.NotFoundError('Cuit no registrado para el usuario')
    return { _id: id, registerType }
}
InvoiceDeliveryService.sendByEmail = async (organization, cuit, invoiceId, to) => {
    if (mailFails) throw new Error('smtp down')
    sent.push([invoiceId, to])
    invoices[invoiceId].mailSentAt = new Date()
}

const getData = (overrides) => ({
    customer: ANA, invoiceType: 'C', items: [{ description: 'Hora extra', units: 2, unitValue: 50, iva: 21 }],
    schedule: { unit: 'WEEK', interval: 1, weekday: today().getUTCDay() }, startDate: today().toISOString(), automatic: false, ...overrides,
})
const create = (overrides) => RecurringInvoiceService.create('org', CUIT, getData(overrides))
const check = (now = at()) => new RecurringInvoiceScheduler().check(now)
const approve = (...ids) => RecurringInvoiceService.approve(user, CUIT, ids)
// Lo que haría invoiceBatchWorker con la última carga
const finishBatch = (status, changes = {}) => {
    const batch = batches[batches.length - 1]
    batch.active = false
    batch.error = changes.error
    batch.items.forEach((item, index) => {
        const invoiceId = `invoice-${batches.length}-${index}`
        Object.assign(item, { status, reason: changes.reason, invoiceId })
        if (status !== 'SKIPPED') invoices[invoiceId] = { _id: invoiceId, status: status }
    })
}

test('the invoice of each date waits for approval, and is generated once', async () => {
    setup()
    await create()
    await check()
    await check()
    assert.equal(runs.length, 1)
    assert.deepEqual([runs[0].status, runs[0].scheduledFor, recurrings[0].nextDate], ['TO_APPROVE', today(), inDays(7)])
    assert.equal(batches.length, 0)
    await check(at(7))
    assert.deepEqual(runs.map(({ scheduledFor }) => scheduledFor), [today(), inDays(7)])
})

test('a restart between generating the invoice and moving the date does not repeat it', async () => {
    setup()
    await create({ automatic: true })
    const { advance } = RecurringInvoiceStore
    RecurringInvoiceStore.advance = async () => { throw new Error('sin conexión') }
    await check()
    RecurringInvoiceStore.advance = advance
    assert.deepEqual(recurrings[0].nextDate, today())
    finishBatch('PROCESSED')
    await check()
    assert.equal(runs.length, 1)
    assert.equal(batches.length, 1)
    assert.deepEqual(recurrings[0].nextDate, inDays(7))
})

test('nothing is generated before 8 in the morning', async () => {
    setup()
    await create({ automatic: true })
    await check(at(0, -121))
    assert.equal(runs.length, 0)
    await check(at(0, -120))
    assert.equal(runs.length, 1)
})

test('a chosen product uses its price of that day, the rest keep theirs', async () => {
    setup()
    const linked = { product: ABONO, description: 'Abono', units: 1, unitValue: 1000, iva: '21' }
    await create({ items: [linked, { description: 'Hora extra', units: 2, unitValue: 50, iva: '21' }] })
    products.get(ABONO).unitValue = 1500
    await check()
    const getPrices = ({ invoiceData }) => invoiceData.items.map(({ unitValue }) => unitValue)
    assert.deepEqual(getPrices(runs[0]), [1500, 50])
    assert.equal('product' in runs[0].invoiceData.items[0], false)
    // Lo que se muestra es lo que se emite, aunque el precio vuelva a cambiar
    products.get(ABONO).unitValue = 9999
    await approve(runs[0]._id)
    assert.deepEqual(getPrices(batches[0].items[0]), [1500, 50])
    // Sin el producto, vale el último precio guardado
    products.clear()
    await check(at(7))
    assert.deepEqual(getPrices(runs[1]), [1000, 50])
})

test('an approved invoice has the date of that day and the current data of the customer', async () => {
    setup()
    await create({ mailTo: 'ana@ejemplo.com', footerNote: 'Alias: ANA', mailMessage: 'Gracias' })
    await check()
    customers.get(ANA).document = '30999888'
    const batch = await approve(runs[0]._id)
    assert.deepEqual([batch.source, batch.total, batch.active], ['RECURRING', 1, true])
    const [{ _id, invoiceData, label }] = batches[0].items
    assert.equal(_id, runs[0]._id)
    assert.match(label, /^Ana, del \d\d\/\d\d\/\d{4}$/)
    assert.deepEqual(invoiceData, {
        invoiceType: 'C', destinatary: 'Ana', destinataryDocumentType: '96', destinataryDocument: '30999888', destinataryVatCondition: 5,
        items: [{ description: 'Hora extra', units: 2, unitValue: 50, iva: '21' }],
        mailTo: 'ana@ejemplo.com', footerNote: 'Alias: ANA', mailMessage: 'Gracias', date: today(),
    })
    finishBatch('PROCESSED')
    await check()
    assert.deepEqual([runs[0].status, runs[0].invoiceId, sent], ['ISSUED', 'invoice-1-0', [['invoice-1-0', 'ana@ejemplo.com']]])
    await check()
    assert.equal(sent.length, 1)
})

test('a customer without document is invoiced as a final consumer', async () => {
    setup()
    Object.assign(customers.get(ANA), { document: '', documentType: '99' })
    await create()
    await check()
    assert.deepEqual([runs[0].invoiceData.destinataryDocumentType, runs[0].invoiceData.destinataryDocument], ['99', '0'])
})

test('approving twice at the same time issues it once', async () => {
    setup()
    await create()
    await check()
    const results = await Promise.allSettled([approve(runs[0]._id), approve(runs[0]._id)])
    assert.deepEqual(results.map(({ status }) => status).sort(), ['fulfilled', 'rejected'])
    assert.equal(batches.length, 1)
    assert.equal(batches[0].items.length, 1)
})

test('with another batch in progress, the approval is undone and the automatic ones wait', async () => {
    setup()
    await create()
    await create({ automatic: true })
    batches.push({ _id: 'other', active: true, items: [] })
    await check()
    assert.deepEqual(runs.map(({ status }) => status), ['TO_APPROVE', 'QUEUED'])
    await assert.rejects(approve(runs[0]._id), BatchInProgressError)
    assert.equal(runs[0].status, 'TO_APPROVE')
    batches[0].active = false
    await check()
    assert.equal(runs[1].status, 'ISSUING')
})

test('the automatic ones are issued alone, but the ones that fail need approval', async () => {
    setup()
    await create({ automatic: true })
    await check()
    assert.equal(runs[0].status, 'ISSUING')
    finishBatch('REJECTED', { reason: 'Documento inválido' })
    await check()
    assert.deepEqual([runs[0].status, runs[0].reason, runs[0].automatic], ['TO_APPROVE', 'Documento inválido', false])
    await check()
    assert.equal(batches.length, 1)
    await approve(runs[0]._id)
    assert.equal(batches.length, 2)
})

test('without connection to AFIP, an automatic one is retried every 30 minutes for a day', async () => {
    setup()
    await create({ automatic: true })
    await check()
    finishBatch('SKIPPED', { error: 'AFIP no responde' })
    await check()
    assert.deepEqual([runs[0].status, runs[0].reason], ['QUEUED', 'AFIP no responde'])
    await check(at(0, 29))
    assert.equal(batches.length, 1)
    await check(at(0, 30))
    assert.equal(batches.length, 2)
    finishBatch('SKIPPED', { error: 'AFIP no responde' })
    await check(at(1))
    assert.deepEqual([runs[0].status, runs[0].reason], ['TO_APPROVE', 'AFIP no responde'])
})

test('one approved by hand, or stopped by the user, is not retried alone', async () => {
    setup()
    await create()
    await create({ automatic: true })
    await check()
    // La automática ya está en una carga
    finishBatch('SKIPPED')
    await check()
    assert.deepEqual([runs[1].status, runs[1].reason], ['TO_APPROVE', 'Detuviste la emisión'])
    await approve(runs[0]._id)
    finishBatch('SKIPPED', { error: 'AFIP no responde' })
    await check()
    assert.deepEqual([runs[0].status, runs[0].reason], ['TO_APPROVE', 'AFIP no responde'])
})

test('one without a clear answer is never issued again until it is verified', async () => {
    for (const [verified, expected] of [['PROCESSED', 'ISSUED'], ['REJECTED', 'TO_APPROVE']]) {
        setup()
        await create({ automatic: true })
        await check()
        finishBatch('PENDING', { reason: 'No sabemos si AFIP la emitió' })
        await check()
        await check(at(0, 60))
        assert.equal(runs[0].status, 'UNCONFIRMED')
        assert.equal(batches.length, 1)
        await assert.rejects(approve(runs[0]._id), /ya no están pendientes/)
        await assert.rejects(RecurringInvoiceService.discardRun('org', CUIT, runs[0]._id), /ya no está pendiente/)
        invoices['invoice-1-0'].status = verified
        await check()
        assert.equal(runs[0].status, expected)
    }
})

test('if the batch was never created, the invoices go back to approval after a while', async () => {
    setup()
    await create({ automatic: true })
    const createBatch = InvoiceBatchStore.create
    InvoiceBatchStore.create = async () => { throw new Error('sin conexión') }
    await check()
    InvoiceBatchStore.create = createBatch
    await check(at(0, 4))
    assert.equal(runs[0].status, 'ISSUING')
    await check(at(0, 5))
    assert.equal(runs[0].status, 'TO_APPROVE')
    assert.match(runs[0].reason, /Revisá que no esté/)
})

test('without a subscription, the automatic ones wait for approval', async () => {
    setup()
    subscribed = false
    await create({ automatic: true })
    await check()
    assert.equal(batches.length, 0)
    assert.equal(runs[0].status, 'TO_APPROVE')
    assert.match(runs[0].reason, /suscripción no está activa/)
})

test('if the mail fails it is retried, and the invoice is issued anyway', async () => {
    setup()
    await create({ automatic: true, mailTo: 'ana@ejemplo.com' })
    await check()
    finishBatch('PROCESSED')
    mailFails = true
    for (let attempt = 1; attempt <= 3; attempt += 1) {
        await check()
        assert.deepEqual([runs[0].status, runs[0].mailAttempts], ['ISSUING', attempt])
    }
    await check()
    assert.equal(runs[0].status, 'ISSUED')
    assert.equal(batches.length, 1)
})

test('one mail a day, only with invoices to approve', async () => {
    setup()
    await create({ automatic: true })
    await check()
    assert.equal(mails.length, 0)
    finishBatch('PROCESSED')
    await create()
    await create({ customer: EMPRESA })
    await check()
    await check()
    assert.equal(mails.length, 1)
    assert.deepEqual(mails[0].to, ['uno@ejemplo.com', 'dos@ejemplo.com'])
    assert.equal(mails[0].subject, 'Tenés 2 facturas para aprobar')
    assert.match(mails[0].text, /Estudio \(CUIT 20-11111111-2\)\n- Ana, del [\d/]+: \$\s?100,00\n- Empresa, del/)
    // Sigue avisando mientras estén pendientes, hasta 7 días
    recurrings.forEach((recurring) => { recurring.active = false })
    for (const [days, count] of [[1, 2], [7, 3], [8, 3]]) {
        await check(at(days))
        assert.equal(mails.length, count, `${days} days`)
    }
    assert.equal(runs.filter(({ status }) => status === 'TO_APPROVE').length, 2)
})

test('an edited invoice changes only that date', async () => {
    setup()
    await create({ items: [{ product: ABONO, description: 'Abono', units: 1, unitValue: 1000, iva: '21' }] })
    await check()
    const data = { customer: EMPRESA, invoiceType: 'C', items: [{ description: 'Abono', units: 1, unitValue: 700, iva: '21' }], footerNote: 'Con descuento' }
    await RecurringInvoiceService.updateRun('org', CUIT, runs[0]._id, data)
    assert.deepEqual([runs[0].invoiceData.destinatary, runs[0].invoiceData.items[0].unitValue, runs[0].invoiceData.footerNote], ['Empresa', 700, 'Con descuento'])
    assert.equal(recurrings[0].footerNote, '')
    await approve(runs[0]._id)
    await assert.rejects(RecurringInvoiceService.updateRun('org', CUIT, runs[0]._id, data), /ya no está pendiente/)
})

test('a discarded invoice is not generated again', async () => {
    setup()
    await create()
    await check()
    await RecurringInvoiceService.discardRun('org', CUIT, runs[0]._id)
    await check()
    assert.deepEqual(runs.map(({ status }) => status), ['DISCARDED'])
    assert.deepEqual((await RecurringInvoiceService.all('org', CUIT)).runs, [])
})

test('resuming does not invoice what was missed, and keeps the rhythm', async () => {
    setup()
    await create({ schedule: { unit: 'WEEK', interval: 2, weekday: today().getUTCDay() } })
    await RecurringInvoiceService.setActive('org', CUIT, 'recurring0', false)
    await check()
    assert.equal(runs.length, 0)
    // Pausada hace 3 semanas
    recurrings[0].nextDate = inDays(-21)
    await RecurringInvoiceService.setActive('org', CUIT, 'recurring0', true)
    assert.deepEqual([recurrings[0].active, recurrings[0].nextDate], [true, inDays(7)])
})

test('the list shows the current prices and only the open invoices', async () => {
    setup()
    await create({ items: [{ product: ABONO, description: 'Abono', units: 1, unitValue: 1000, iva: '21' }] })
    await check()
    Object.assign(products.get(ABONO), { name: 'Abono premium', unitValue: 3000 })
    const { recurringInvoices: [recurring], runs: [run] } = await RecurringInvoiceService.all('org', CUIT)
    assert.deepEqual(recurring.items, [{ product: ABONO, description: 'Abono premium', units: 1, unitValue: 3000, iva: '21' }])
    assert.deepEqual([recurring.customerName, run.customerName, run.items[0].unitValue], ['Ana', 'Ana', 1000])
    await assert.rejects(RecurringInvoiceService.all('other', CUIT), errors.NotFoundError)
})

test('rejects invalid data, without saving it', async () => {
    setup()
    const item = { description: 'Abono', units: 1, unitValue: 100, iva: '21' }
    const schedule = { unit: 'MONTH', interval: 1, monthDay: 10 }
    for (const [data, message] of [
        [{ customer: undefined }, /cliente/], [{ customer: { $ne: null } }, /cliente/], [{ customer: CUIT }, /cliente/],
        [{ invoiceType: 'A' }, /tipo de factura/], [{ invoiceType: 'NOTA_CREDITO_C' }, /tipo de factura/],
        [{ items: [] }, /al menos un ítem/], [{ items: [null] }, /Revisá/], [{ items: Array(101).fill(item) }, /hasta 100/],
        ...[{ units: 0 }, { units: '1' }, { unitValue: -1 }, { unitValue: NaN }, { iva: '22' }, { description: ' ' }].map((change) => [{ items: [{ ...item, ...change }] }, /Revisá/]),
        [{ schedule: undefined }, /cada cuánto/], [{ schedule: { ...schedule, interval: 0 } }, /cada cuánto/], [{ schedule: { ...schedule, interval: 13 } }, /cada cuánto/],
        [{ schedule: { ...schedule, monthDay: 32 } }, /entre 1 y 31/], [{ schedule: { unit: 'WEEK', interval: 1, weekday: 7 } }, /día de la semana/],
        [{ startDate: undefined }, /desde cuándo/], [{ startDate: 'ayer' }, /desde cuándo/], [{ startDate: inDays(-1).toISOString() }, /anterior a hoy/],
        [{ automatic: 'false' }, /directamente/], [{ mailTo: 'ana' }, /correo/],
        [{ footerNote: 'a'.repeat(301) }, /hasta 300/], [{ footerNote: '1\n2\n3\n4\n5' }, /4 renglones/], [{ mailMessage: 'a'.repeat(1001) }, /hasta 1000/],
    ]) {
        await assert.rejects(create(data), (err) => err instanceof errors.ValidationError && message.test(err.message), JSON.stringify(data)?.slice(0, 200))
    }
    registerType = 'RESPONSABLE_INSCRIPTO'
    await assert.rejects(create({ invoiceType: 'A' }), /factura A a un cliente con condición Consumidor Final/)
    await assert.rejects(create({ invoiceType: 'B', customer: EMPRESA }), /factura B a un cliente con condición Responsable Inscripto/)
    assert.equal(recurrings.length, 0)
    await create({ invoiceType: 'A', customer: EMPRESA })
    await assert.rejects(approve({ $ne: null }), /Elegí las facturas/)
})
