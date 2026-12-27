import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createHash } from 'node:crypto'

process.env.JWT_SECRET_KEY = 'secret'
process.env.MERCADOLIBRE_APP_ID = '99'
process.env.MERCADOLIBRE_APP_SECRET = 'app-secret'
process.env.MERCADOLIBRE_REDIRECT_URI = 'https://facturama.test/mercadolibre/callback'

const { default: SalesService } = await import('../src/services/sales/salesService')
const { default: AFIPService } = await import('../src/services/AFIPService')
const { default: cuitModel } = await import('../src/models/invoicer/Cuit')
const { default: invoiceModel } = await import('../src/models/invoicer/Invoice')
const { default: accountModel } = await import('../src/models/invoicer/SalesAccount')

const user = { _id: 'user', organization: 'org' }

// Mercado Libre falso: responde lo que indique `api` según la ruta y guarda los pedidos
let api
let requests
const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
        const { pathname, searchParams } = new URL(req.url, 'http://localhost')
        const form = Object.fromEntries(new URLSearchParams(body))
        requests.push({ pathname, params: Object.fromEntries(searchParams), headers: req.headers, form })
        const [status, data] = api[pathname]?.({ params: searchParams, form }) || [404, {}]
        res.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' })
        res.end(JSON.stringify(data))
    })
})
await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
server.unref()
process.env.MERCADOLIBRE_API_URL = `http://127.0.0.1:${server.address().port}`

// Modelos en memoria
let accounts
let invoices
let issued
const matchesValue = (value, expected) => {
    if (expected?.$lt) return value < expected.$lt
    return expected === null ? value == null : value === expected
}
const matches = (doc, { $or, ...filter }) => Object.entries(filter).every(([key, value]) => matchesValue(doc[key], value))
    && (!$or || $or.some((option) => matches(doc, option)))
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
}
invoiceModel.find = () => query(invoices.map((invoice) => ({ ...invoice, toJSON: () => invoice })))
AFIPService.prototype.getNextInvoiceNumber = async () => 8
AFIPService.prototype.createAFIPInvoice = async (cuitId, organization, data) => { issued.push(data) }

const HOUR = 60 * 60 * 1000
const account = (overrides) => ({
    _id: '1', channel: 'mercadolibre', accountId: '1', name: 'MITIENDA', cuit: 'cuit', organization: 'org',
    accessToken: 'token', refreshToken: 'refresh', expiresAt: new Date(Date.now() + HOUR), ...overrides,
})
const order = (overrides) => ({
    id: 10, pack_id: null, status: 'paid', currency_id: 'ARS', date_created: '2026-12-23T22:00:00.000-04:00', total_amount: 1000,
    seller: { id: 1 }, buyer: { id: 7, nickname: 'ANA', billing_info: { id: 'b1' } }, shipping: { id: 50 },
    order_items: [{ item: { title: 'Remera' }, quantity: 1, unit_price: 1000 }],
    payments: [{ status: 'approved' }], context: { channel: 'marketplace', flows: [] }, ...overrides,
})
const cart = [order({ id: 11, pack_id: 90, payments: [{ id: 801, status: 'approved' }] }), order({ id: 12, pack_id: 90, payments: [{ id: 802, status: 'approved' }], total_amount: 500, order_items: [{ item: { title: 'Gorra' }, quantity: 1, unit_price: 500 }] })]
const tokens = { access_token: 'new', refresh_token: 'new-refresh', expires_in: 21600, user_id: 1 }

const setup = ({ routes = {}, connected = [], existing = [], orders = [] } = {}) => {
    requests = []
    issued = []
    accounts = connected
    invoices = existing
    api = {
        '/oauth/token': () => [200, tokens],
        '/users/me': () => [200, { nickname: 'MITIENDA', site_id: 'MLA' }],
        '/orders/search': ({ params }) => {
            const results = orders.filter(({ status }) => (params.get('order.status') === 'cancelled') === (status === 'cancelled'))
            const offset = Number(params.get('offset'))
            return [200, { results: results.slice(offset, offset + Number(params.get('limit'))), paging: { total: results.length } }]
        },
        '/orders/billing-info/MLA/b1': () => [200, { buyer: { billing_info: {
            name: 'Ana', last_name: 'Pérez', identification: { type: 'DNI', number: '30111222' },
            taxes: { taxpayer_type: { description: 'Consumidor Final' } },
        } } }],
        '/shipments/50/costs': () => [200, { receiver: { cost: 200 } }],
        '/packs/90': () => [200, { id: 90, shipment: { id: 50 }, orders: cart.map(({ id }) => ({ id })) }],
        ...Object.fromEntries([...cart, ...orders].map((item) => [`/orders/${item.id}`, () => [200, item]])),
        ...routes,
    }
}
const authorize = async (cuitId = 'cuit') => new URL(await SalesService.getAuthorizationUrl('mercadolibre', cuitId, user)).searchParams
const connect = async (state) => SalesService.connect('mercadolibre', 'cuit', user, { code: 'abc', state: state || (await authorize()).get('state') })
const invoiceSale = (orderId) => SalesService.invoiceSale('cuit', 'org', { channel: 'mercadolibre', accountId: '1', orderId })
const oauthError = (error, status = 400) => ({ '/oauth/token': () => [status, { error }] })

test('connects an account with PKCE and keeps both tokens', async () => {
    setup()
    const params = await authorize()
    assert.equal(params.get('redirect_uri'), process.env.MERCADOLIBRE_REDIRECT_URI)
    assert.equal(params.get('code_challenge_method'), 'S256')
    assert.deepEqual(await connect(params.get('state')), { channel: 'mercadolibre', accountId: '1', name: 'MITIENDA' })
    const { form } = requests[0]
    assert.equal(createHash('sha256').update(form.code_verifier).digest('base64url'), params.get('code_challenge'))
    assert.equal(form.redirect_uri, process.env.MERCADOLIBRE_REDIRECT_URI)
    assert.equal(accounts[0].accessToken, 'new')
    assert.equal(accounts[0].refreshToken, 'new-refresh')
    assert.ok(accounts[0].expiresAt - Date.now() > 5 * HOUR)
})

test('rejects a connection without a valid state', async () => {
    setup()
    const other = (await authorize('other')).get('state')
    await assert.rejects(SalesService.connect('mercadolibre', 'cuit', user, { code: 'abc' }), /Volvé a conectar la cuenta/)
    await assert.rejects(connect(other), /Volvé a conectar la cuenta/)
    assert.equal(requests.length, 0)
})

test('explains why an account cannot be connected', async () => {
    for (const [routes, message] of [
        [oauthError('invalid_operator_user_id'), /colaborador/],
        [oauthError('invalid_grant'), /permiso de Mercado Libre venció/],
        [{ '/oauth/token': () => [200, { ...tokens, refresh_token: undefined }] }, /No se pudo completar/],
        [{ '/users/me': () => [200, { nickname: 'BR', site_id: 'MLB' }] }, /Argentina/],
    ]) {
        setup({ routes })
        await assert.rejects(connect(), message)
        assert.equal(accounts.length, 0)
    }
})

test('simultaneous requests use the refresh token only once', async () => {
    setup({ connected: [account({ expiresAt: new Date(Date.now() - 1000) })] })
    await Promise.all([1, 2, 3].map(() => SalesService.listSales('cuit', 'org', 30)))
    const refreshes = requests.filter(({ pathname }) => pathname === '/oauth/token')
    assert.equal(refreshes.length, 1)
    assert.equal(refreshes[0].form.refresh_token, 'refresh')
    assert.equal(accounts[0].refreshToken, 'new-refresh')
    assert.equal(accounts[0].refreshLockedUntil, null)
    const searches = requests.filter(({ pathname }) => pathname === '/orders/search')
    assert.equal(searches.length, 6)
    assert.ok(searches.every(({ headers }) => headers.authorization === 'Bearer new'))
})

test('asks to reconnect when the permission was revoked, and can retry after a failure', async () => {
    const expired = () => [account({ expiresAt: new Date(0) })]
    setup({ connected: expired(), routes: oauthError('invalid_grant') })
    assert.match((await SalesService.listSales('cuit', 'org', 30)).errors[0], /MITIENDA: .*Volvé a conectar la cuenta/)
    setup({ connected: expired(), routes: oauthError('server_error', 500) })
    assert.match((await SalesService.listSales('cuit', 'org', 30)).errors[0], /Volvé a intentarlo/)
    api['/oauth/token'] = () => [200, tokens]
    assert.deepEqual((await SalesService.listSales('cuit', 'org', 30)).errors, [])
})

test('lists a cart as one sale, with the status of its invoice', async () => {
    const saved = (orderId, overrides) => ({
        cuit: 'cuit', status: 'PROCESSED', saleKey: `mercadolibre:1:${orderId}`, destinatary: 'Ana Pérez', items: [{ units: 1, unitValue: 1200 }],
        saleOrder: { channel: 'mercadolibre', accountId: '1', orderId }, ...overrides,
    })
    setup({
        connected: [account()],
        orders: [
            order(), ...cart, order({ id: 13, status: 'cancelled' }), order({ id: 14, status: 'cancelled' }),
            order({ id: 15 }), order({ id: 16, context: { channel: 'proximity' } }), order({ id: 17, status: 'payment_required' }),
        ],
        existing: [saved('14'), saved('15')],
    })
    const { sales } = await SalesService.listSales('cuit', 'org', 30)
    assert.deepEqual(sales.map(({ orderId, status, total, refunded }) => [orderId, status, total, refunded]).sort(), [
        ['10', 'NOT_INVOICED', 1000, false],
        ['14', 'INVOICED', 1200, true],
        ['15', 'INVOICED', 1200, false],
        ['90', 'NOT_INVOICED', 1500, false],
    ])
    assert.equal(sales.find(({ orderId }) => orderId === '15').customer, 'Ana Pérez')
    // Los datos de la factura se piden aparte
    assert.equal(sales[0].invoiceData, undefined)
})

test('reads every page of the search', async () => {
    setup({ connected: [account()], orders: Array.from({ length: 120 }, (_, id) => order({ id: 1000 + id })) })
    const { sales } = await SalesService.listSales('cuit', 'org', 30)
    assert.equal(sales.length, 120)
    setup({ connected: [account()], routes: { '/orders/search': () => [200, { results: [], paging: { total: 9000 } }] } })
    assert.match((await SalesService.listSales('cuit', 'org', 30)).errors[0], /demasiadas ventas/)
})

test('completes the visible sales, and one that fails does not stop the others', async () => {
    setup({
        connected: [account()],
        orders: [order(), order({ id: 20 }), order({ id: 21, status: 'cancelled' })],
        routes: { '/orders/20': () => [500, {}] },
    })
    const key = (orderId) => ({ channel: 'mercadolibre', accountId: '1', orderId })
    const { drafts } = await SalesService.getDrafts('cuit', 'org', [key('10'), key('20'), key('21'), key('x'), key('404'), { ...key('10'), accountId: '2' }])
    assert.equal(drafts[0].total, 1200)
    assert.equal(drafts[0].customer, 'Ana Pérez')
    assert.deepEqual(drafts[0].missing, [])
    assert.match(drafts[1].error, /Volvé a intentarlo/)
    assert.match(drafts[2].missing[0], /ya no figura como pagada/)
    assert.match(drafts[3].error, /no es válido/)
    assert.match(drafts[4].error, /no encontró/)
    assert.match(drafts[5].error, /no está conectada/)
})

test('invoices a cart once, with all its products and one shipping', async () => {
    setup({ connected: [account()] })
    await invoiceSale('90')
    assert.deepEqual(issued[0].items.map(({ description, unitValue }) => [description, unitValue]), [['Remera', 1000], ['Gorra', 500], ['Envío', 200]])
    assert.deepEqual(issued[0].saleOrder, { channel: 'mercadolibre', accountId: '1', orderId: '90', number: 90, paymentIds: ['801', '802'] })
    assert.equal(issued[0].invoiceType, 'B')
    // Una de sus órdenes no se puede facturar suelta
    await assert.rejects(invoiceSale('11'), /no existe en esta cuenta/)
    assert.equal(issued.length, 1)
})

test('does not invoice a sale that is not ready', async () => {
    const orderWith = (overrides) => ({ '/orders/10': () => [200, order(overrides)] })
    for (const [routes, message] of [
        [orderWith({ status: 'cancelled' }), /ya no figura como pagada/],
        [orderWith({ seller: { id: 2 } }), /no existe en esta cuenta/],
        [orderWith({ buyer: { id: 7 } }), /Falta un DNI o CUIT/],
        [{ '/shipments/50/costs': () => [404, {}] }, /envío/],
        [{ '/packs/10/fiscal_documents': () => [200, { fiscal_documents: [{ id: 'f' }] }] }, /ya tiene una factura en Mercado Libre/],
        [{ '/packs/10/fiscal_documents': () => [403, {}] }, /No pudimos comprobar/],
    ]) {
        setup({ connected: [account()], orders: [order()], routes })
        await assert.rejects(invoiceSale('10'), message)
        assert.equal(issued.length, 0)
    }
})

test('shows which channels can be connected', async () => {
    setup({ connected: [account()] })
    const { channels } = await SalesService.getIntegrations('cuit', 'org')
    assert.deepEqual(channels, [
        { channel: 'tiendanube', available: false, accounts: [] },
        { channel: 'mercadolibre', available: true, accounts: [{ channel: 'mercadolibre', accountId: '1', name: 'MITIENDA' }] },
        { channel: 'mercadopago', available: false, accounts: [] },
    ])
    await assert.rejects(SalesService.getAuthorizationUrl('tiendanube', 'cuit', user), /no está disponible/)
    await assert.rejects(SalesService.getAuthorizationUrl('otro', 'cuit', user), /no existe/)
})
