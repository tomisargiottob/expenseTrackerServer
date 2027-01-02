import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import errors from 'common-errors'
import express from 'express'

const { default: AFIPService } = await import('../src/services/AFIPService')
const { default: CatalogService } = await import('../src/services/catalogService')
const { default: CuitService } = await import('../src/services/cuitService')
const { default: InvoiceBatchService } = await import('../src/services/invoiceBatchService')
const { default: InvoiceBatchStore, BatchInProgressError } = await import('../src/services/invoiceBatchStore')
const { InvoiceBatchWorker } = await import('../src/services/invoiceBatchWorker')
const { default: SalesService } = await import('../src/services/sales/salesService')
const { default: InvoiceController } = await import('../src/controllers/invoicer/invoices')
const { default: InvoiceBatchController } = await import('../src/controllers/invoicer/invoiceBatches')
const { default: invoiceModel } = await import('../src/models/invoicer/Invoice')
const { withCuitLock } = await import('../src/utils/keyedLock')

const MINUTE = 60 * 1000
const user = { _id: 'user', organization: 'org' }

// La cola en memoria, en lugar de Mongo
let batches
const isOwned = (workerId, _id) => batches.find((batch) => batch._id === _id && batch.lockedBy === workerId)
Object.assign(InvoiceBatchStore, {
    create: async (data) => {
        if (batches.some(({ activeCuit }) => activeCuit === data.cuit)) throw new BatchInProgressError()
        batches.push({
            ...data, _id: `batch${batches.length}`, activeCuit: data.cuit, status: 'QUEUED', createdAt: new Date(),
            items: data.items.map((item, index) => ({ ...item, _id: `item${index}`, status: 'QUEUED' })),
        })
    },
    findCurrent: async () => batches[batches.length - 1],
    isActive: async (cuitId) => batches.some(({ activeCuit }) => activeCuit === cuitId),
    requestStop: async (cuitId, _id) => { batches.find((batch) => batch._id === _id).stopRequested = true },
    dismiss: async (cuitId, _id) => { batches.find((batch) => batch._id === _id).dismissedAt = new Date() },
    claim: async (workerId, runningIds) => {
        const batch = batches.find(({ _id, activeCuit, lockedBy }) => activeCuit && !lockedBy && !runningIds.includes(_id))
        if (!batch) return null
        Object.assign(batch, { lockedBy: workerId, status: 'RUNNING' })
        return { ...batch, items: batch.items.map((item) => ({ ...item })) }
    },
    renew: async (workerId, _id) => isOwned(workerId, _id) || null,
    updateItem: async (workerId, _id, itemId, changes) => {
        const batch = isOwned(workerId, _id)
        if (batch) Object.assign(batch.items.find((item) => item._id === itemId), changes)
        return Boolean(batch)
    },
    finish: async (workerId, _id, changes) => {
        const batch = isOwned(workerId, _id)
        Object.assign(batch, changes, { finishedAt: new Date(), activeCuit: undefined, lockedBy: undefined })
        batch.items.filter(({ status }) => status === 'QUEUED').forEach((item) => { item.status = 'SKIPPED' })
    },
    release: async (workerId) => { batches.filter(({ lockedBy }) => lockedBy === workerId).forEach((batch) => { batch.lockedBy = undefined }) },
})

// AFIP: solo acepta el número siguiente al último. answers dice qué hace con cada destinatario
let issued
let invoices
let answers
let down
let verifications
const reject = (invoice, reason) => {
    Object.assign(invoice, { status: 'REJECTED', reason })
    throw new Error(reason)
}
const afipService = {
    getNextInvoiceNumber: async () => {
        if (down) throw down
        return issued.length + 1
    },
    createAFIPInvoice: async (cuitId, organization, data) => {
        const answer = answers[data.destinatary]
        if (answer === 'invalid') throw new errors.ValidationError('Indicá la condición frente al IVA del destinatario')
        const invoice = { ...data, createdAt: new Date() }
        invoices.push(invoice)
        if (data.number !== issued.length + 1) reject(invoice, 'Numero incorrecto')
        if (answer === 'rejected') reject(invoice, 'Fecha incorrecta')
        if (answer === 'lost') {
            delete answers[data.destinatary]
            throw new Error('socket hang up')
        }
        issued.push(data)
        if (answer === 'silent') throw new Error('timeout')
        invoice.status = 'PROCESSED'
        return [invoice]
    },
    verifyInvoice: async (cuitId, organization, invoiceId) => {
        verifications += 1
        if (down) throw down
        const invoice = invoices.find(({ _id }) => _id === invoiceId)
        const isIssued = issued.some(({ _id }) => _id === invoiceId)
        Object.assign(invoice, isIssued ? { status: 'PROCESSED' } : { status: 'REJECTED', reason: 'AFIP no recibió la factura' })
        return invoice.status
    },
}
AFIPService.prototype.getNextInvoiceNumber = afipService.getNextInvoiceNumber
AFIPService.prototype.createAFIPInvoice = afipService.createAFIPInvoice
invoiceModel.findOne = async ({ _id }) => invoices.find((invoice) => invoice._id === _id) || null
CuitService.one = async (organization, id) => {
    if (organization !== 'org') throw new errors.NotFoundError('Cuit no registrado para el usuario')
    return { _id: id }
}

let waits
const createWorker = (wait = async () => {}) => {
    const worker = new InvoiceBatchWorker({ afipService, wait: async (time) => { waits.push(time); await wait(time) } })
    worker.started = true
    return worker
}
const setup = () => {
    batches = []
    issued = []
    invoices = []
    answers = {}
    waits = []
    down = undefined
    verifications = 0
}
const row = (destinatary, overrides) => ({
    row: 2, date: '2026-12-24T00:00:00.000Z', invoiceType: 'C', destinatary, destinataryDocument: '30111222', destinataryDocumentType: '96',
    destinataryVatCondition: 5, items: [{ description: 'Servicio', units: 1, unitValue: 121, iva: 21 }], ...overrides,
})
const create = (names, data) => InvoiceBatchService.create('cuit', user, { source: 'SPREADSHEET', invoices: names.map((name) => row(name)), ...data })
const until = async (condition) => {
    for (let attempt = 0; !condition(); attempt += 1) {
        assert.ok(attempt < 500, 'The batch did not advance')
        await new Promise((resolve) => { setTimeout(resolve, 2) })
    }
}
// Hasta que el proceso no tenga nada más para hacer
const run = async (worker = createWorker()) => {
    await worker.wake()
    await until(() => !worker.running.size)
    return InvoiceBatchService.getCurrent('cuit', 'org')
}
const getStatuses = () => batches[0].items.map(({ status }) => status)
const getIssued = () => issued.map(({ destinatary, number }) => [destinatary, number])

test('issues in date order, with consecutive numbers', async () => {
    setup()
    const created = await create([], {
        invoices: [row('Ana', { row: 2, date: '2026-12-26T00:00:00.000Z' }), row('Beto', { row: 3, date: '2026-12-24T00:00:00.000Z' }), row('Caro', { row: 4, date: '2026-12-26T00:00:00.000Z' })],
    })
    assert.deepEqual([created.active, created.total, created.issued], [true, 3, 0])
    const summary = await run()
    assert.deepEqual(getIssued(), [['Beto', 1], ['Ana', 2], ['Caro', 3]])
    assert.deepEqual([summary.active, summary.status, summary.issued, summary.failed], [false, 'FINISHED', 3, 0])
})

test('tells when a batch is over, with its result already saved', async () => {
    setup()
    await create([], { invoices: [row('Ana', { row: 2 })] })
    const worker = createWorker()
    const seen = []
    worker.onRunEnd = () => seen.push([worker.running.size, batches[0].status])
    await run(worker)
    assert.deepEqual(seen, [[0, 'FINISHED']])
})

test('a rejected invoice does not take a number, and its reason is kept', async () => {
    setup()
    answers = { Beto: 'rejected', Caro: 'invalid' }
    await create([], { invoices: ['Ana', 'Beto', 'Caro', 'Dani'].map((name, index) => row(name, { row: index + 2 })) })
    const summary = await run()
    assert.deepEqual(getIssued(), [['Ana', 1], ['Dani', 2]])
    assert.deepEqual([summary.status, summary.issued, summary.failed], ['FINISHED', 2, 2])
    assert.deepEqual(summary.failures, [
        { label: 'Fila 3', reason: 'Fecha incorrecta' },
        { label: 'Fila 4', reason: 'Indicá la condición frente al IVA del destinatario' },
    ])
})

test('asks AFIP about an invoice without an answer before going on', async () => {
    setup()
    answers = { Ana: 'silent', Beto: 'lost' }
    await create(['Ana', 'Beto', 'Caro'])
    const summary = await run()
    // Ana se había emitido. A Beto AFIP no lo recibió: se vuelve a emitir, una sola vez
    assert.deepEqual(getIssued(), [['Ana', 1], ['Beto', 2], ['Caro', 3]])
    assert.deepEqual([summary.issued, summary.failed, summary.verifying], [3, 0, false])
    assert.equal(verifications, 2)
    assert.ok(waits.every((time) => time > 1.9 * MINUTE))
})

test('stopping lets the current invoice finish and skips the rest', async () => {
    setup()
    await create(['Ana', 'Beto', 'Caro'])
    const { createAFIPInvoice } = afipService
    afipService.createAFIPInvoice = async (...args) => {
        await InvoiceBatchService.stop('cuit', 'org', 'batch0')
        return createAFIPInvoice(...args)
    }
    try {
        const summary = await run()
        assert.deepEqual(getIssued(), [['Ana', 1]])
        assert.deepEqual([summary.status, summary.issued, summary.skipped, summary.error], ['STOPPED', 1, 2, undefined])
        assert.deepEqual(summary.skippedLabels, ['Fila 2', 'Fila 2'])
    } finally {
        afipService.createAFIPInvoice = createAFIPInvoice
    }
})

test('without connection it stops with one reason, instead of rejecting every invoice', async () => {
    for (const [error, attempts] of [[new Error('AFIP no responde'), 3], [new errors.ValidationError('AFIP no responde'), 1]]) {
        setup()
        down = error
        await create(['Ana', 'Beto'])
        const summary = await run()
        assert.deepEqual([summary.status, summary.error, summary.failed, summary.skipped], ['STOPPED', 'AFIP no responde', 0, 2])
        assert.equal(waits.length, attempts - 1)
        assert.equal(invoices.length, 0)
    }
})

test('stops if AFIP does not say whether it issued an invoice', async () => {
    setup()
    answers = { Ana: 'silent' }
    await create(['Ana', 'Beto'])
    // Se cae después de recibir la primera
    const summary = await run(createWorker(async () => { down = new Error('AFIP no responde') }))
    assert.deepEqual(getStatuses(), ['PENDING', 'SKIPPED'])
    assert.match(summary.error, /no sabemos si se emitió/)
    assert.match(summary.failures[0].reason, /Verificala/)
    assert.equal(issued.length, 1)
})

test('a restart resumes the batch without issuing twice', async () => {
    const old = () => new Date(Date.now() - 3 * MINUTE)
    for (const [name, saved, isIssued, expected] of [
        ['nothing was saved', undefined, false, [['Ana', 1], ['Beto', 2]]],
        ['it was issued', { status: 'PROCESSED' }, true, [['Ana', 1], ['Beto', 2]]],
        ['it was rejected', { status: 'REJECTED', reason: 'Fecha incorrecta' }, false, [['Beto', 1]]],
        ['issued, but the answer was lost', { status: 'PENDING', createdAt: old() }, true, [['Ana', 1], ['Beto', 2]]],
        ['AFIP never received it', { status: 'PENDING', createdAt: old() }, false, [['Ana', 1], ['Beto', 2]]],
    ]) {
        setup()
        await create(['Ana', 'Beto'])
        Object.assign(batches[0].items[0], { status: 'PROCESSING', invoiceId: 'half' })
        const invoice = { ...row('Ana'), _id: 'half', number: 1, ...saved }
        if (saved) invoices.push(invoice)
        if (isIssued) issued.push(invoice)
        const summary = await run()
        assert.deepEqual(getIssued(), expected, name)
        assert.equal(summary.active, false, name)
    }
})

test('closing waits for the current invoice and leaves the rest for the next process', async () => {
    setup()
    await create(['Ana', 'Beto'])
    const worker = createWorker()
    const { createAFIPInvoice } = afipService
    let closed
    afipService.createAFIPInvoice = async (...args) => {
        closed = worker.close()
        await new Promise((resolve) => { setTimeout(resolve, 20) })
        return createAFIPInvoice(...args)
    }
    try {
        await worker.wake()
        await until(() => closed)
        await closed
        assert.deepEqual(getIssued(), [['Ana', 1]])
        await until(() => !worker.running.size)
        assert.equal(batches[0].lockedBy, undefined)
    } finally {
        afipService.createAFIPInvoice = createAFIPInvoice
    }
    const summary = await run()
    assert.deepEqual(getIssued(), [['Ana', 1], ['Beto', 2]])
    assert.equal(summary.issued, 2)
})

test('a batch that belongs to another process is left alone', async () => {
    setup()
    await create(['Ana', 'Beto'])
    const worker = createWorker()
    const { createAFIPInvoice } = afipService
    afipService.createAFIPInvoice = async (...args) => {
        batches[0].lockedBy = 'other'
        return createAFIPInvoice(...args)
    }
    try {
        await run(worker)
        assert.deepEqual(getIssued(), [['Ana', 1]])
        assert.equal(batches[0].lockedBy, 'other')
        assert.equal(batches[0].finishedAt, undefined)
    } finally {
        afipService.createAFIPInvoice = createAFIPInvoice
    }
})

test('keeps only the known fields of each row', async () => {
    setup()
    const fake = { _id: 'fake', number: 99, status: 'PROCESSED', saleOrder: { orderId: '1' }, saleKey: 'fake', mailTo: 'a@b.com', cae: 1, issuer: {} }
    await create([], { invoices: [row('Ana', { ...fake, date: undefined })] })
    const { invoiceData } = batches[0].items[0]
    assert.deepEqual(Object.keys(fake).filter((name) => name in invoiceData), [])
    // Sin fecha, la del día
    assert.deepEqual(invoiceData.date, batches[0].date)
    await run()
    assert.notEqual(issued[0]._id, 'fake')
    assert.equal(issued[0].number, 1)
})

test('rejects a batch with invalid rows, without creating it', async () => {
    setup()
    const invalid = [
        [{ invoices: [] }, /No hay facturas/],
        [{ invoices: undefined }, /No hay facturas/],
        [{ invoices: Array(1001).fill(row('Ana')) }, /hasta 1000/],
        [{ source: 'OTHER' }, /origen/],
        [{ source: 'SALES', sales: [null] }, /venta no es válida/],
        ...[
            null, row('Ana', { invoiceType: 'NOTA_CREDITO_C' }), row('Ana', { invoiceType: undefined }), row(''), row('Ana', { items: [] }),
            row('Ana', { items: [null] }), row('Ana', { items: [{ description: 'Uno', units: '1', unitValue: 1, iva: 21 }] }), row('Ana', { date: 'ayer' }),
        ].map((invoice) => [{ invoices: [invoice] }, /^Fila \d: /]),
    ]
    for (const [data, message] of invalid) {
        await assert.rejects(create(['Ana'], data), (err) => err instanceof errors.ValidationError && message.test(err.message), JSON.stringify(data).slice(0, 200))
    }
    await assert.rejects(InvoiceBatchService.create('cuit', { ...user, organization: 'other' }, {}), errors.NotFoundError)
    assert.equal(batches.length, 0)
})

test('sales take their data from the channel, with the date of the request', async () => {
    setup()
    const { getSaleInvoiceData } = SalesService
    const requests = []
    SalesService.getSaleInvoiceData = async (cuitId, organization, sale) => {
        requests.push(sale)
        if (sale.orderId === '6') throw new errors.NotFoundError('La venta no existe en esta cuenta')
        return { ...row('Ana', { date: undefined }), saleOrder: sale }
    }
    try {
        await create([], {
            source: 'SALES',
            sales: [{ channel: 'tiendanube', accountId: 1, orderId: 5, number: 105, invoiceData: 'fake' }, { channel: 'tiendanube', accountId: 1, orderId: 6, number: 106 }],
        })
        batches[0].date = new Date('2026-12-24T00:00:00.000Z')
        const summary = await run()
        assert.deepEqual(requests[0], { channel: 'tiendanube', accountId: '1', orderId: '5' })
        assert.deepEqual(issued[0].date, new Date('2026-12-24T00:00:00.000Z'))
        assert.deepEqual(summary.failures, [{ label: 'Tiendanube #106', reason: 'La venta no existe en esta cuenta' }])
    } finally {
        SalesService.getSaleInvoiceData = getSaleInvoiceData
    }
})

test('saves the customers and products only if asked, and only of the issued ones', async () => {
    const { saveFromInvoice } = CatalogService
    let saved
    CatalogService.saveFromInvoice = async (cuitId, { destinatary }) => { saved.push(destinatary); throw new Error('sin conexión') }
    try {
        for (const [saveToCatalog, expected] of [[true, ['Ana', 'Caro']], [undefined, []]]) {
            setup()
            saved = []
            answers = { Beto: 'rejected' }
            await create(['Ana', 'Beto', 'Caro'], { saveToCatalog })
            assert.equal((await run()).issued, 2)
            assert.deepEqual(saved, expected)
        }
    } finally {
        CatalogService.saveFromInvoice = saveFromInvoice
    }
})

test('tasks of the same CUIT take turns, even if one fails', async () => {
    const events = []
    const task = (name, fails) => async () => {
        events.push(`start ${name}`)
        await new Promise((resolve) => { setTimeout(resolve, 5) })
        events.push(`end ${name}`)
        if (fails) throw new Error(name)
    }
    const results = await Promise.allSettled([withCuitLock('a', task('1', true)), withCuitLock('a', task('2')), withCuitLock('b', task('3'))])
    assert.deepEqual(results.map(({ status }) => status), ['rejected', 'fulfilled', 'fulfilled'])
    assert.ok(events.indexOf('start 2') > events.indexOf('end 1'))
    assert.ok(events.indexOf('start 3') < events.indexOf('end 1'))
})

// Las rutas
const app = express()
app.use(express.json())
app.use((req, res, next) => { res.locals.user = user; next() })
app.post('/:id/invoices', InvoiceController.createInvoice)
app.post('/:id/invoiceBatches', InvoiceBatchController.create)
app.get('/:id/invoiceBatches/current', InvoiceBatchController.getCurrent)
app.post('/:id/invoiceBatches/:batchId/stop', InvoiceBatchController.stop)
const server = app.listen(0, '127.0.0.1')
await new Promise((resolve) => { server.once('listening', resolve) })
server.unref()
const send = (method, path, body) => new Promise((resolve, reject) => {
    const req = http.request({
        port: server.address().port, host: '127.0.0.1', method, path, agent: false, headers: { 'Content-Type': 'application/json' },
    }, (res) => {
        let text = ''
        res.on('data', (chunk) => { text += chunk })
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }))
    })
    req.on('error', reject)
    req.end(body && JSON.stringify(body))
})

test('each invoice keeps where it came from, and the browser cannot choose it', async () => {
    setup()
    await create([], { invoices: [row('Ana', { origin: 'RECURRING' })] })
    await run()
    assert.equal(issued[0].origin, 'SPREADSHEET')
    const { getSaleInvoiceData } = SalesService
    SalesService.getSaleInvoiceData = async (cuitId, organization, sale) => ({ ...row('Beto', { date: undefined }), saleOrder: sale })
    try {
        await create([], { source: 'SALES', sales: [{ channel: 'tiendanube', accountId: 1, orderId: 5 }] })
        await run()
    } finally {
        SalesService.getSaleInvoiceData = getSaleInvoiceData
    }
    // El canal lo pone createAFIPInvoice, según la venta
    assert.equal(issued[1].origin, undefined)
    await send('POST', '/cuit/invoices', { invoiceData: { ...row('Caro'), number: 3, origin: 'RECURRING' } })
    assert.equal(issued[2].origin, 'MANUAL')
})

test('a CUIT has one batch at a time', async () => {
    setup()
    const data = { source: 'SPREADSHEET', invoices: [row('Ana')] }
    assert.equal((await send('POST', '/cuit/invoiceBatches', data)).status, 202)
    const repeated = await send('POST', '/cuit/invoiceBatches', data)
    assert.equal(repeated.status, 409)
    assert.match(repeated.body.message, /Ya hay una carga en curso/)
    assert.equal((await send('POST', '/other/invoiceBatches', data)).status, 202)
    assert.equal((await send('POST', '/cuit/invoiceBatches/invalid/stop')).status, 404)
})

test('the summary does not include the invoices, and disappears when dismissed', async () => {
    setup()
    assert.equal((await send('GET', '/cuit/invoiceBatches/current')).body.batch, null)
    await create(['Ana'])
    await run()
    const { body } = await send('GET', '/cuit/invoiceBatches/current')
    assert.equal(body.batch.issued, 1)
    assert.equal(JSON.stringify(body).includes('Ana'), false)
    await InvoiceBatchService.dismiss('cuit', 'org', body.batch.id)
    assert.equal((await send('GET', '/cuit/invoiceBatches/current')).body.batch, null)
})

test('an invoice made by hand takes a new number only during a batch', async () => {
    setup()
    issued.push({}, {})
    const body = { invoiceData: { ...row('Ana'), number: 1 } }
    const outdated = await send('POST', '/cuit/invoices', body)
    assert.deepEqual([outdated.status, outdated.body.message], [400, 'Numero incorrecto'])
    await create(['Beto'])
    assert.equal((await send('POST', '/cuit/invoices', body)).status, 200)
    await run()
    assert.deepEqual(getIssued().slice(2), [['Ana', 3], ['Beto', 4]])
})
