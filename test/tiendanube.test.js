import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createHmac } from 'node:crypto'
import express from 'express'
import jwt from 'jsonwebtoken'

process.env.JWT_SECRET_KEY = 'secret'
process.env.TIENDANUBE_APP_ID = '99'
process.env.TIENDANUBE_APP_SECRET = 'app-secret'
process.env.TIENDANUBE_USER_AGENT = 'Facturama (test)'

const { default: SalesService } = await import('../src/services/sales/salesService')
const { default: webhooksRouter } = await import('../src/routes/tiendanubeWebhooksRoute')
const { default: AFIPService } = await import('../src/services/AFIPService')
const { default: MailService } = await import('../src/services/mailingService')
const { default: cuitModel } = await import('../src/models/invoicer/Cuit')
const { default: invoiceModel } = await import('../src/models/invoicer/Invoice')
const { default: storeModel } = await import('../src/models/invoicer/SalesAccount')
const { default: userModel } = await import('../src/models/User')
const { default: getUser } = await import('../src/middlewares/authMiddleware')

const user = { _id: 'user', organization: 'org' }

// Tiendanube falsa: responde lo que indique `api` según la ruta y guarda los pedidos
let api
let requests
const listen = (handler) => new Promise((resolve) => {
    const server = http.createServer(handler)
    server.listen(0, '127.0.0.1', () => { server.unref(); resolve(`http://127.0.0.1:${server.address().port}`) })
})
const url = await listen((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
        const { pathname, searchParams } = new URL(req.url, 'http://localhost')
        requests.push({ pathname, params: Object.fromEntries(searchParams), headers: req.headers, body: body && JSON.parse(body) })
        const [status, data, headers = {}] = api[pathname]?.(searchParams) || [404, {}]
        res.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close', ...headers })
        res.end(JSON.stringify(data))
    })
})
process.env.TIENDANUBE_API_URL = url
process.env.TIENDANUBE_AUTH_URL = `${url}/apps`

// Modelos en memoria
let stores
let invoices
let issued
const matches = (doc, filter) => Object.entries(filter).every(([key, value]) => doc[key] === value)
const query = (value) => ({ select: async () => value, sort: async () => value, then: (resolve) => resolve(value) })
cuitModel.findOne = ({ organization, _id }) => {
    const cuit = { _id, organization, registerType: 'MONOTRIBUTO', vat: 21 }
    return query(organization === 'org' ? { ...cuit, toJSON: () => cuit } : null)
}
storeModel.findOne = (filter) => query(stores.find((store) => matches(store, filter)) || null)
storeModel.find = (filter) => query(stores.filter((store) => matches(store, filter)))
storeModel.updateOne = async (filter, data, options = {}) => {
    const store = stores.find((item) => matches(item, filter))
    if (store) Object.assign(store, data)
    else if (options.upsert) stores.push({ _id: filter.accountId, ...filter, ...data })
}
storeModel.deleteOne = async (filter) => {
    const before = stores.length
    stores = stores.filter((store) => !matches(store, filter))
    return { deletedCount: before - stores.length }
}
invoiceModel.find = () => query(invoices.map((invoice) => ({ ...invoice, toJSON: () => invoice })))
AFIPService.prototype.getNextInvoiceNumber = async () => 8
AFIPService.prototype.createAFIPInvoice = async (cuitId, organization, data) => { issued.push(data) }

const order = (overrides) => ({
    id: 5, number: 105, status: 'open', payment_status: 'paid', currency: 'ARS', created_at: '2026-12-24T01:00:00+0000',
    subtotal: '1000.00', discount: '0.00', total: '1000.00', contact_name: 'Ana', contact_identification: '30111222',
    products: [{ name: 'Remera', quantity: 1, price: '1000.00' }], ...overrides,
})
const store = (overrides) => ({ _id: '1', channel: 'tiendanube', accountId: '1', name: 'Tienda', cuit: 'cuit', organization: 'org', accessToken: 'old', ...overrides })
const invoice = (overrides) => ({ cuit: 'cuit', status: 'PROCESSED', saleKey: 'tiendanube:1:5', saleOrder: { channel: 'tiendanube', accountId: '1', orderId: '5' }, ...overrides })

const setup = ({ routes = {}, connected = [], existing = [] } = {}) => {
    requests = []
    issued = []
    stores = connected
    invoices = existing
    api = {
        '/apps/authorize/token': () => [200, { access_token: 'new', user_id: 1 }],
        '/1/store': () => [200, { name: { es: 'Mi tienda' } }],
        ...routes,
    }
}
const getState = async (cuitId = 'cuit', from = user) =>
    new URL(await SalesService.getAuthorizationUrl('tiendanube', cuitId, from)).searchParams.get('state')

test('connects a store and keeps its token', async () => {
    setup()
    const connected = await SalesService.connect('tiendanube', 'cuit', user, { code: 'abc', state: await getState() })
    assert.deepEqual(connected, { channel: 'tiendanube', accountId: '1', name: 'Mi tienda' })
    assert.equal(stores[0].accessToken, 'new')
    assert.equal(stores[0].cuit, 'cuit')
    assert.deepEqual(requests[0].body, { client_id: '99', client_secret: 'app-secret', grant_type: 'authorization_code', code: 'abc' })
    assert.equal(requests[1].headers.authorization, 'Bearer new')
    assert.equal(requests[1].headers['user-agent'], 'Facturama (test)')
})

test('rejects a state that expired, was altered, or belongs to another CUIT or user', async () => {
    setup()
    const expired = jwt.sign({ purpose: 'sales-channel', channel: 'tiendanube', cuit: 'cuit', organization: 'org', userId: 'user' }, 'secret', { expiresIn: -1 })
    const session = jwt.sign({ user: { id: 'user' } }, 'secret')
    const states = [expired, `${await getState()}x`, session, await getState('other'), await getState('cuit', { ...user, _id: 'other' })]
    for (const state of states) {
        await assert.rejects(SalesService.connect('tiendanube', 'cuit', user, { code: 'abc', state }), /Volvé a conectar la cuenta/)
    }
    assert.equal(requests.length, 0)
    assert.equal(stores.length, 0)
})

test('the state cannot be used as a session', async () => {
    const token = await getState()
    const res = { locals: {}, status(code) { this.code = code; return this }, json() {} }
    let entered = false
    await getUser({ header: () => token, params: {} }, res, () => { entered = true })
    assert.equal(entered, false)
})

test('does not connect to a CUIT from another organization', async () => {
    setup()
    await assert.rejects(SalesService.connect('tiendanube', 'cuit', { _id: 'x', organization: 'other' }, { code: 'abc' }), /Cuit no registrado/)
    assert.equal(requests.length, 0)
})

test('a store cannot move to another CUIT, and its first connection keeps working', async () => {
    setup({ connected: [store({ cuit: 'first' })] })
    await assert.rejects(SalesService.connect('tiendanube', 'cuit', user, { code: 'abc' }), /ya está conectada a otro CUIT/)
    assert.equal(stores.length, 1)
    assert.equal(stores[0].cuit, 'first')
    assert.equal(stores[0].accessToken, 'new')
})

test('explains an expired code', async () => {
    for (const response of [[200, { error: 'invalid_grant' }], [400, {}]]) {
        setup({ routes: { '/apps/authorize/token': () => response } })
        await assert.rejects(SalesService.connect('tiendanube', 'cuit', user, { code: 'abc' }), /El permiso de Tiendanube venció/)
    }
})

test('lists paid sales with the status of their invoice', async () => {
    const orders = [
        order({ id: 1 }), order({ id: 2 }), order({ id: 3 }), order({ id: 4 }), order({ id: 5, payment_status: 'refunded' }),
        order({ id: 6, payment_status: 'refunded' }), order({ id: 7, payment_status: 'pending' }), order({ id: 8 }),
    ]
    const of = (orderId, overrides) => invoice({ saleKey: `tiendanube:1:${orderId}`, saleOrder: { channel: 'tiendanube', accountId: '1', orderId }, ...overrides })
    setup({
        routes: { '/1/orders': () => [200, orders] },
        connected: [store()],
        existing: [
            of('2'),
            of('3', { status: 'REJECTED', saleKey: undefined }),
            of('4', { status: 'PENDING' }),
            of('5'),
            // Una rechazada posterior no tapa a la vigente
            of('8'), of('8', { status: 'REJECTED', saleKey: undefined }),
        ],
    })
    const { sales, errors } = await SalesService.listSales('cuit', 'org', 30)
    assert.deepEqual(errors, [])
    assert.deepEqual(sales.map(({ orderId, status, refunded }) => [orderId, status, refunded]), [
        ['1', 'NOT_INVOICED', false], ['2', 'INVOICED', false], ['3', 'REJECTED', false],
        ['4', 'PENDING', false], ['5', 'INVOICED', true], ['8', 'INVOICED', false],
    ])
    // 01:00 UTC todavía es el día anterior en Argentina
    assert.equal(sales[0].date.toISOString(), '2026-12-23T00:00:00.000Z')
})

test('does not show an invoice issued with another CUIT', async () => {
    setup({ routes: { '/1/orders': () => [200, [order()]] }, connected: [store()], existing: [invoice({ cuit: 'other' })] })
    const { sales } = await SalesService.listSales('cuit', 'org', 30)
    assert.equal(sales[0].status, 'OTHER_CUIT')
    assert.equal(sales[0].invoice, undefined)
})

test('reads every page and waits when there are too many requests', async () => {
    const page = Array.from({ length: 200 }, (_, id) => order({ id }))
    let limited = false
    setup({
        connected: [store()],
        routes: {
            '/1/orders': (params) => {
                if (!limited) { limited = true; return [429, {}, { 'x-rate-limit-reset': '1' }] }
                return params.get('page') === '1' ? [200, page] : [404, {}]
            },
        },
    })
    const { sales } = await SalesService.listSales('cuit', 'org', 30)
    assert.equal(sales.length, 200)
    assert.deepEqual(requests.map(({ params }) => params.page), ['1', '1', '2'])
})

test('a store that fails does not hide the others', async () => {
    setup({
        connected: [store(), store({ _id: '2', accountId: '2', name: 'Otra' })],
        routes: { '/1/orders': () => [200, [order()]], '/2/orders': () => [401, {}] },
    })
    const { sales, errors } = await SalesService.listSales('cuit', 'org', 30)
    assert.equal(sales.length, 1)
    assert.deepEqual(errors, ['Otra: Tiendanube ya no autoriza la conexión. Volvé a conectar la tienda.'])
})

test('invoices a complete sale with the next number', async () => {
    setup({ routes: { '/1/orders/5': () => [200, order({ gateway_id: '123456789' })] }, connected: [store()] })
    await SalesService.invoiceSale('cuit', 'org', { channel: 'tiendanube', accountId: '1', orderId: '5' })
    assert.equal(issued[0].number, 8)
    assert.deepEqual(issued[0].saleOrder, { channel: 'tiendanube', accountId: '1', orderId: '5', number: 105, paymentIds: ['123456789'] })
})

test('does not invoice an incomplete or refunded sale, or one from a store that is not connected', async () => {
    for (const [data, connected, message] of [
        [order({ contact_identification: null }), [store()], /Falta un DNI o CUIT/],
        [order({ payment_status: 'refunded' }), [store()], /ya no figura como pagada/],
        [order(), [store({ cuit: 'other' })], /no está conectada/],
    ]) {
        setup({ routes: { '/1/orders/5': () => [200, data] }, connected })
        await assert.rejects(SalesService.invoiceSale('cuit', 'org', { channel: 'tiendanube', accountId: '1', orderId: '5' }), message)
        assert.equal(issued.length, 0)
    }
})

// Webhooks
const app = express()
app.use(express.json({ verify: (req, res, body) => { req.rawBody = body } }))
app.use(webhooksRouter)
const webhooksUrl = await listen(app)
const sendWebhook = (path, data, sign = (body) => createHmac('sha256', 'app-secret').update(body).digest('hex')) => {
    const body = JSON.stringify(data)
    return new Promise((resolve, reject) => {
        const req = http.request(`${webhooksUrl}${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Connection: 'close', 'x-linkedstore-hmac-sha256': sign(body) },
        }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)) })
        req.on('error', reject)
        req.end(body)
    })
}

test('rejects a webhook without a valid signature', async () => {
    setup({ connected: [store()], routes: { '/1/store': () => [401, {}] } })
    for (const signature of ['', 'x', createHmac('sha256', 'other').update('{"store_id":1}').digest('hex')]) {
        assert.equal(await sendWebhook('/app-uninstalled', { store_id: 1 }, () => signature), 401)
    }
    assert.equal(stores.length, 1)
})

test('uninstalling removes the store', async () => {
    for (const path of ['/app-uninstalled', '/store-redact']) {
        setup({ connected: [store()], routes: { '/1/store': () => [401, {}] } })
        assert.equal(await sendWebhook(path, { store_id: 1 }), 200)
        assert.equal(stores.length, 0)
    }
})

test('a late webhook does not remove a reinstalled store, and a failure asks for a retry', async () => {
    setup({ connected: [store()] })
    assert.equal(await sendWebhook('/app-uninstalled', { store_id: 1 }), 200)
    assert.equal(stores.length, 1)
    setup({ connected: [store()], routes: { '/1/store': () => [500, {}] } })
    assert.equal(await sendWebhook('/app-uninstalled', { store_id: 1 }), 500)
    assert.equal(stores.length, 1)
})

test('sends the customer data to the users of the CUIT', async () => {
    setup({ connected: [store()], existing: [invoice()] })
    userModel.find = async () => [{ email: 'ana@ejemplo.com' }]
    const sent = new Promise((resolve) => { MailService.prototype.sendCustomerData = async (data) => resolve(data) })
    assert.equal(await sendWebhook('/customers-data-request', { store_id: 1, customer: { identification: '30111222' }, orders_requested: [5] }), 200)
    const { to, invoices: found } = await sent
    assert.deepEqual(to, ['ana@ejemplo.com'])
    assert.equal(found.length, 1)
})

test('redacting a customer erases the email of their invoices, even after uninstalling', async () => {
    const byOrder = { 'saleOrder.channel': 'tiendanube', 'saleOrder.accountId': '1', 'saleOrder.orderId': { $in: ['5'] } }
    const data = { store_id: 1, customer: { identification: '30.111.222' }, orders_to_redact: [5] }
    let update
    invoiceModel.updateMany = async (...args) => { update = args }

    setup({ connected: [store()] })
    assert.equal(await sendWebhook('/customers-redact', data), 200)
    assert.deepEqual(update, [
        { $or: [{ ...byOrder, cuit: 'cuit' }, { cuit: 'cuit', destinataryDocument: '30111222' }] },
        { $unset: { mailTo: 1 } },
    ])

    setup({ connected: [] })
    assert.equal(await sendWebhook('/customers-redact', data), 200)
    assert.deepEqual(update[0], { $or: [byOrder] })

    invoiceModel.updateMany = async () => { throw new Error('down') }
    assert.equal(await sendWebhook('/customers-redact', data), 500)
})
