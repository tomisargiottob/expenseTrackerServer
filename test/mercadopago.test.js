import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createHash } from 'node:crypto'

process.env.JWT_SECRET_KEY = 'secret'
process.env.MERCADOPAGO_APP_ID = '99'
process.env.MERCADOPAGO_APP_SECRET = 'app-secret'
process.env.MERCADOPAGO_REDIRECT_URI = 'https://facturama.test/mercadopago/callback'
process.env.TIENDANUBE_APP_ID = '98'
process.env.TIENDANUBE_APP_SECRET = 'app-secret'
process.env.TIENDANUBE_USER_AGENT = 'Facturama (test)'

const { default: SalesService } = await import('../src/services/sales/salesService')
const { default: AFIPService } = await import('../src/services/AFIPService')
const { default: cuitModel } = await import('../src/models/invoicer/Cuit')
const { default: invoiceModel } = await import('../src/models/invoicer/Invoice')
const { default: accountModel } = await import('../src/models/invoicer/SalesAccount')

const user = { _id: 'user', organization: 'org' }
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const daysAgo = (days) => new Date(Date.now() - days * DAY).toISOString()

// Mercado Pago y Tiendanube falsos: responden lo que indique `api` según la ruta y guardan los pedidos
let api
let requests
const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
        const { pathname, searchParams } = new URL(req.url, 'http://localhost')
        requests.push({ pathname, params: Object.fromEntries(searchParams), headers: req.headers, body: body && JSON.parse(body) })
        const [status, data] = api[pathname]?.(searchParams) || [404, {}]
        res.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' })
        res.end(JSON.stringify(data))
    })
})
await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
server.unref()
process.env.MERCADOPAGO_API_URL = `http://127.0.0.1:${server.address().port}`
process.env.TIENDANUBE_API_URL = process.env.MERCADOPAGO_API_URL

// Modelos en memoria
let accounts
let invoices
let issued
let invoiceFilters
const matches = (doc, filter) => Object.entries(filter).every(([key, value]) => {
    if (key === '$or') return value.some((option) => matches(doc, option))
    return value === null ? doc[key] == null : doc[key] === value
})
const copy = (doc) => (doc ? { ...doc } : null)
const query = (value) => ({ select: async () => value, sort: async () => value, then: (resolve) => resolve(value) })
cuitModel.findOne = ({ organization, _id }) => {
    const cuit = { _id, organization, registerType: 'RESPONSABLE_INSCRIPTO', vat: 21 }
    return query(organization === 'org' ? { ...cuit, toJSON: () => cuit } : null)
}
accountModel.findOne = (filter) => query(copy(accounts.find((account) => matches(account, filter))))
accountModel.find = (filter) => query(accounts.filter((account) => matches(account, filter)).map(copy))
accountModel.findOneAndUpdate = (filter, data) => {
    const account = accounts.find((item) => matches(item, filter))
    if (account) Object.assign(account, data)
    return query(copy(account))
}
accountModel.updateOne = async (filter, data, options = {}) => {
    const account = accounts.find((item) => matches(item, filter))
    if (account) Object.assign(account, data)
    else if (options.upsert) accounts.push({ _id: filter.accountId, ...filter, ...data })
    return { matchedCount: account ? 1 : 0 }
}
invoiceModel.find = (filter) => {
    invoiceFilters.push(filter)
    return query(invoices.map((invoice) => ({ ...invoice, toJSON: () => invoice })))
}
AFIPService.prototype.getNextInvoiceNumber = async () => 8
AFIPService.prototype.createAFIPInvoice = async (cuitId, organization, data) => { issued.push(data) }

const account = (overrides) => ({
    _id: '1', channel: 'mercadopago', accountId: '1', name: 'MICUENTA', cuit: 'cuit', organization: 'org',
    accessToken: 'token', refreshToken: 'refresh', expiresAt: new Date(Date.now() + HOUR), ...overrides,
})
const store = { _id: '2', channel: 'tiendanube', accountId: '2', name: 'Tienda', cuit: 'cuit', organization: 'org', accessToken: 'store' }
const PAYMENT = 100000001
const payment = (overrides) => ({
    id: PAYMENT, collector_id: 1, status: 'approved', operation_type: 'regular_payment', payment_type_id: 'credit_card', currency_id: 'ARS',
    date_approved: daysAgo(1), description: 'Café', transaction_amount: 1000, transaction_amount_refunded: 0, payer: { id: 7 }, ...overrides,
})
const transfer = (overrides) => payment({ operation_type: 'money_transfer', payment_type_id: 'account_money', ...overrides })
const order = (overrides) => ({
    id: 5, number: 105, status: 'open', payment_status: 'paid', currency: 'ARS', created_at: daysAgo(1), gateway_id: String(PAYMENT),
    subtotal: '1000.00', discount: '0.00', total: '1000.00', contact_name: 'Ana', contact_identification: '30111222',
    products: [{ name: 'Remera', quantity: 1, price: '1000.00' }], ...overrides,
})
const tokens = { access_token: 'new', refresh_token: 'new-refresh', expires_in: 15552000, user_id: 1 }

const setup = ({ routes = {}, connected = [], existing = [], payments = [], orders = [] } = {}) => {
    requests = []
    issued = []
    invoiceFilters = []
    accounts = connected
    invoices = existing
    api = {
        '/oauth/token': () => [200, tokens],
        '/users/me': () => [200, { nickname: 'MICUENTA', site_id: 'MLA' }],
        '/v1/payments/search': (params) => {
            const offset = Number(params.get('offset'))
            return [200, { results: payments.slice(offset, offset + Number(params.get('limit'))), paging: { total: payments.length } }]
        },
        '/2/orders': () => [200, orders],
        ...Object.fromEntries(payments.map((item) => [`/v1/payments/${item.id}`, () => [200, item]])),
        ...Object.fromEntries(orders.map((item) => [`/2/orders/${item.id}`, () => [200, item]])),
        ...routes,
    }
}
const authorize = async () => new URL(await SalesService.getAuthorizationUrl('mercadopago', 'cuit', user))
const connect = async (state) => SalesService.connect('mercadopago', 'cuit', user, { code: 'abc', state: state || (await authorize()).searchParams.get('state') })
const list = () => SalesService.listSales('cuit', 'org', 30)
const listKeys = async () => (await list()).sales.map(({ channel, orderId, status }) => [channel, orderId, status])
const invoiceSale = (orderId, channel = 'mercadopago', accountId = '1') => SalesService.invoiceSale('cuit', 'org', { channel, accountId, orderId })
const update = (data, { channel = 'mercadopago', accountId = '1', cuit = 'cuit' } = {}) => SalesService.updateAccount(channel, cuit, 'org', accountId, data)

test('connects an account with PKCE and keeps both tokens', async () => {
    setup()
    const { origin, pathname, searchParams } = await authorize()
    assert.equal(`${origin}${pathname}`, 'https://auth.mercadopago.com/authorization')
    assert.equal(searchParams.get('platform_id'), 'mp')
    assert.equal(searchParams.get('code_challenge_method'), 'S256')
    assert.deepEqual(await connect(searchParams.get('state')), { channel: 'mercadopago', accountId: '1', name: 'MICUENTA' })
    const { body } = requests[0]
    assert.equal(createHash('sha256').update(body.code_verifier).digest('base64url'), searchParams.get('code_challenge'))
    assert.equal(body.redirect_uri, process.env.MERCADOPAGO_REDIRECT_URI)
    assert.equal(accounts[0].refreshToken, 'new-refresh')
    assert.ok(accounts[0].expiresAt - Date.now() > 179 * DAY)
    await assert.rejects(SalesService.connect('mercadopago', 'cuit', user, { code: 'abc' }), /no es válido/)
})

test('explains why an account cannot be connected', async () => {
    for (const [routes, message] of [
        [{ '/oauth/token': () => [400, { error: 'invalid_grant' }] }, /permiso de Mercado Pago venció/],
        [{ '/oauth/token': () => [200, { ...tokens, refresh_token: undefined }] }, /No se pudo completar/],
        [{ '/users/me': () => [200, { nickname: 'BR', site_id: 'MLB' }] }, /Argentina/],
    ]) {
        setup({ routes })
        await assert.rejects(connect(), message)
        assert.equal(accounts.length, 0)
    }
})

test('renews the token once, and asks to reconnect when the permission was revoked', async () => {
    const expired = () => [account({ expiresAt: new Date(0) })]
    setup({ connected: expired(), payments: [payment()] })
    await Promise.all([list(), list()])
    assert.equal(requests.filter(({ pathname }) => pathname === '/oauth/token').length, 1)
    assert.ok(requests.filter(({ pathname }) => pathname.includes('search')).every(({ headers }) => headers.authorization === 'Bearer new'))
    setup({ connected: expired(), routes: { '/oauth/token': () => [400, { error: 'invalid_grant' }] } })
    assert.match((await list()).errors[0], /MICUENTA: Mercado Pago ya no autoriza/)
})

test('reads every page of the period', async () => {
    setup({ connected: [account()], payments: Array.from({ length: 120 }, (_, id) => payment({ id: PAYMENT + id })) })
    const { sales } = await list()
    assert.equal(sales.length, 120)
    const { params } = requests[0]
    assert.equal(params['collector.id'], '1')
    assert.equal(params.range, 'date_approved')
    assert.ok(Math.abs(new Date(params.end_date) - new Date(params.begin_date) - 30 * DAY) < 60000)
    assert.equal(new Set(requests.map(({ params: { end_date: end } }) => end)).size, 1)
    setup({ connected: [account()], routes: { '/v1/payments/search': () => [200, { results: [], paging: { total: 9000 } }] } })
    assert.match((await list()).errors[0], /demasiados cobros/)
})

test('lists the payments with their draft and the status of their invoice', async () => {
    const saved = (orderId) => ({
        cuit: 'cuit', status: 'PROCESSED', saleKey: `mercadopago:1:${orderId}`, paymentKeys: [`org:${orderId}`],
        saleOrder: { channel: 'mercadopago', accountId: '1', orderId: String(orderId) },
    })
    setup({
        connected: [account()],
        payments: [
            payment(), payment({ id: 2, status: 'refunded' }), payment({ id: 3, status: 'refunded' }), payment({ id: 4, status: 'pending' }),
            payment({ id: 5 }), transfer({ id: 6 }), payment({ id: 7, order: { type: 'mercadolibre' } }),
        ],
        existing: [saved(3), saved(5)],
    })
    const { sales } = await list()
    assert.deepEqual(sales.map(({ orderId, status, refunded }) => [orderId, status, refunded]).sort(), [
        [String(PAYMENT), 'NOT_INVOICED', false], ['3', 'INVOICED', true], ['5', 'INVOICED', false],
    ].sort())
    const sale = sales.find(({ orderId }) => orderId === String(PAYMENT))
    assert.equal(sale.total, 1000)
    assert.equal(sale.review, undefined)
    assert.deepEqual(sale.missing, [])
    assert.equal(sale.invoiceData.items[0].description, 'Café')
})

test('transfers are off until they are turned on, and ask for a review', async () => {
    setup({ connected: [account()], payments: [transfer()] })
    assert.deepEqual(await listKeys(), [])
    await assert.rejects(invoiceSale(String(PAYMENT)), /no existe en esta cuenta/)
    await update({ includeTransfers: true })
    const { sales } = await list()
    assert.match(sales[0].review, /Es una transferencia/)
    assert.deepEqual(sales[0].missing, [])
    await invoiceSale(String(PAYMENT))
    assert.equal(issued.length, 1)
    // Volver a conectar no cambia lo elegido
    await connect()
    assert.equal(accounts[0].includeTransfers, true)
    const { channels } = await SalesService.getIntegrations('cuit', 'org')
    assert.equal(channels[2].accounts[0].includeTransfers, true)
})

test('only changes the transfers of a connected Mercado Pago account', async () => {
    setup({ connected: [account(), { ...store }] })
    await assert.rejects(update({ includeTransfers: 'true' }), /no es válido/)
    await assert.rejects(update(undefined), /no es válido/)
    await assert.rejects(update({ includeTransfers: true }, { channel: 'tiendanube', accountId: '2' }), /no es válido/)
    await assert.rejects(update({ includeTransfers: true }, { accountId: '9' }), /no está conectada/)
    await assert.rejects(update({ includeTransfers: true }, { cuit: 'other' }), /no está conectada/)
    assert.ok(accounts.every(({ includeTransfers }) => !includeTransfers))
})

test('invoices a payment with its own id, whatever the list said', async () => {
    setup({ connected: [account()], payments: [payment(), payment({ id: 2, status: 'refunded' }), payment({ id: 3, collector_id: 9 }), payment({ id: 4, transaction_amount: 10000000 })] })
    await invoiceSale(String(PAYMENT))
    assert.deepEqual(issued[0].saleOrder, { channel: 'mercadopago', accountId: '1', orderId: String(PAYMENT), number: PAYMENT, paymentIds: [String(PAYMENT)] })
    assert.equal(issued[0].destinataryDocumentType, '99')
    await assert.rejects(invoiceSale('2'), /ya no figura como pagada/)
    await assert.rejects(invoiceSale('3'), /no existe en esta cuenta/)
    await assert.rejects(invoiceSale('4'), /ARCA pide/)
    await assert.rejects(invoiceSale('404'), /no encontró/)
    await assert.rejects(invoiceSale('../users/me'), /no es válido/)
    assert.equal(issued.length, 1)
})

test('a sale of a store paid with Mercado Pago is listed once', async () => {
    setup({ connected: [account(), { ...store }], payments: [payment(), payment({ id: 100000002 })], orders: [order()] })
    assert.deepEqual((await listKeys()).sort(), [['mercadopago', '100000002', 'NOT_INVOICED'], ['tiendanube', '5', 'NOT_INVOICED']])
    // El pedido es anterior al período y se pagó adentro: no se muestra ninguno de los dos
    setup({ connected: [account(), { ...store }], payments: [payment()], orders: [order({ created_at: daysAgo(40) })] })
    assert.deepEqual(await listKeys(), [])
    const { params } = requests.find(({ pathname }) => pathname === '/2/orders')
    assert.ok(Date.now() - new Date(params.created_at_min) > 59 * DAY)
    // Sin Mercado Pago no se leen pedidos de más
    setup({ connected: [{ ...store }], orders: [order()] })
    await list()
    assert.ok(Date.now() - new Date(requests[0].params.created_at_min) < 31 * DAY)
})

test('a payment invoiced from one channel shows as invoiced in the other', async () => {
    const invoice = (saleOrder) => ({
        cuit: 'cuit', number: 3, status: 'PROCESSED', saleKey: 'key', paymentKeys: [`org:${PAYMENT}`], saleOrder,
    })
    // Primero el cobro, y la tienda se conectó después
    setup({
        connected: [account(), { ...store }], payments: [payment()], orders: [order()],
        existing: [invoice({ channel: 'mercadopago', accountId: '1', orderId: String(PAYMENT) })],
    })
    assert.deepEqual(await listKeys(), [['tiendanube', '5', 'INVOICED']])
    // Primero el pedido, y la tienda ya no está conectada
    setup({ connected: [account()], payments: [payment()], existing: [invoice({ channel: 'tiendanube', accountId: '2', orderId: '5' })] })
    assert.deepEqual(await listKeys(), [])
    assert.deepEqual(invoiceFilters[0].$or[1], { paymentKeys: { $in: [`org:${PAYMENT}`] } })
})

test('asks for a review when the sales of another account could not be read', async () => {
    setup({ connected: [account(), { ...store }], payments: [payment()], routes: { '/2/orders': () => [500, {}] } })
    const { sales, errors } = await list()
    assert.equal(errors.length, 1)
    assert.match(sales[0].review, /No pudimos comprobar si es el cobro de una venta de Tienda/)
})
