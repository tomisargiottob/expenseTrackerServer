import test from 'node:test'
import assert from 'node:assert/strict'
import forge from 'node-forge'
import OverviewController from '../src/controllers/invoicer/overview'
import OverviewService from '../src/services/overviewService'
import balanceModel from '../src/models/invoicer/Balance'
import cuitModel from '../src/models/invoicer/Cuit'
import invoiceModel from '../src/models/invoicer/Invoice'
import purchaseVatModel from '../src/models/invoicer/PurchaseVat'
import recurringInvoiceRunModel from '../src/models/invoicer/RecurringInvoiceRun'

const OWNER = 'org-owner'
const MONO = '64b000000000000000000001'
const REGISTERED = '64b000000000000000000002'

const createPem = (notAfter) => {
    const keys = forge.pki.rsa.generateKeyPair(1024)
    const certificate = forge.pki.createCertificate()
    certificate.publicKey = keys.publicKey
    certificate.serialNumber = '01'
    certificate.validity.notAfter = notAfter
    certificate.setSubject([{ name: 'commonName', value: 'test' }])
    certificate.setIssuer([{ name: 'commonName', value: 'test' }])
    certificate.sign(keys.privateKey, forge.md.sha256.create())
    return forge.pki.certificateToPem(certificate)
}
const EXPIRATION = new Date('2027-03-10T15:00:00.000Z')
const PEM = createPem(EXPIRATION)

let cuits
let invoices
let queries

// El select excluye campos con { certificate: 0 } o pide uno solo con 'certificate'
cuitModel.find = (where) => ({
    select: (fields) => {
        queries.push(['cuits', where])
        if (typeof fields === 'string') {
            const ids = where._id.$in.map(String)
            return { lean: async () => cuits.filter(({ _id }) => ids.includes(_id)).map(({ _id, certificate }) => ({ _id, certificate })) }
        }
        return Promise.resolve(cuits.filter(({ organization }) => organization === where.organization).map((cuit) => {
            const visible = Object.fromEntries(Object.entries(cuit).filter(([name]) => fields[name] !== 0))
            return { _id: cuit._id, toJSON: () => visible }
        }))
    },
})
balanceModel.aggregate = async ([{ $match }]) => {
    queries.push(['balances', $match])
    return [{ _id: MONO, total: 1500 }]
}

const isInMonth = (date, { $gte, $lt }) => new Date(date) >= $gte && new Date(date) < $lt
invoiceModel.find = (where) => {
    queries.push(['invoices', where])
    const found = invoices.filter(({ cuit, status, date, invoiceType }) => where.cuit.$in.includes(cuit)
        && status === where.status && isInMonth(date, where.date) && where.invoiceType.$in.includes(invoiceType))
    return { select: () => ({ lean: async () => found }) }
}
invoiceModel.aggregate = async ([{ $match }]) => {
    const [pending, rejected] = $match.$or
    const counts = {}
    invoices
        .filter(({ cuit }) => $match.cuit.$in.includes(cuit))
        .filter(({ status, date, version }) => (status === pending.status && version !== pending.version.$ne) || (status === rejected.status && isInMonth(date, rejected.date)))
        .forEach(({ cuit, status }) => {
            counts[`${cuit}-${status}`] ??= { _id: { cuit, status }, count: 0 }
            counts[`${cuit}-${status}`].count += 1
        })
    return Object.values(counts)
}

// Las recurrentes para aprobar
let runs = []
recurringInvoiceRunModel.aggregate = async ([{ $match }]) => {
    assert.equal($match.status, 'TO_APPROVE')
    return runs.filter(({ _id }) => $match.cuit.$in.includes(_id))
}

let purchases = []
purchaseVatModel.find = ({ cuit, period }) => ({
    lean: async () => purchases.filter((item) => cuit.$in.includes(item.cuit) && item.period === period),
})

const createInvoice = (overrides) => ({
    cuit: REGISTERED, status: 'PROCESSED', invoiceType: 'A', date: '2026-12-15T00:00:00.000Z',
    items: [{ units: 1, unitValue: 121, iva: '21' }], ...overrides,
})
const setup = ({ mono, registered, ...data } = {}) => {
    queries = []
    invoices = data.invoices ?? []
    const base = { organization: OWNER, certificate: PEM, privateKey: 'secret-key', vat: 21 }
    cuits = [
        { ...base, _id: MONO, registerType: 'MONOTRIBUTO', monotributoCategory: 'B', ...mono },
        { ...base, _id: REGISTERED, cuit: '30-11111111-4', registerType: 'RESPONSABLE_INSCRIPTO', ...registered },
        { ...base, _id: '64b000000000000000000009', organization: 'org-other', registerType: 'MONOTRIBUTO' },
    ]
}
const NOW = new Date('2026-12-20T15:00:00.000Z')
const getOverview = async (now = NOW) => {
    const [mono, registered] = await OverviewService.getOverview(OWNER, now)
    return { mono, registered }
}

test('returns only the CUITs of the organization, without their certificate or key', async () => {
    setup()
    const res = {
        locals: { user: { organization: OWNER } },
        status(code) { this.statusCode = code; return this },
        json(body) { this.body = body; return this },
    }
    await OverviewController.getOverview({}, res)
    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.body.map(({ id }) => id), [MONO, REGISTERED])
    const text = JSON.stringify(res.body)
    assert.equal(text.includes('secret-key') || text.includes('BEGIN CERTIFICATE'), false)
    assert.deepEqual(queries.find(([name]) => name === 'balances')[1].cuit, { $in: [MONO, REGISTERED] })
})

test('an account without CUITs does not query anything else', async () => {
    setup()
    assert.deepEqual(await OverviewService.getOverview('org-empty'), [])
    assert.deepEqual(queries, [['cuits', { organization: 'org-empty' }]])
})

test('an error answers in Spanish without its detail', async () => {
    setup()
    const { getOverview: original } = OverviewService
    OverviewService.getOverview = async () => { throw new Error('mongo down') }
    const res = { locals: { user: {} }, status(code) { this.statusCode = code; return this }, json(body) { this.body = body } }
    try {
        await OverviewController.getOverview({}, res)
    } finally {
        OverviewService.getOverview = original
    }
    assert.equal(res.statusCode, 500)
    assert.equal(res.body.message, 'No se pudo cargar la visión global')
})

test('billing is zero for a CUIT without balances', async () => {
    setup()
    const { mono, registered } = await getOverview()
    assert.equal(mono.billed, 1500)
    assert.equal(registered.billed, 0)
})

test('adds the VAT of the month and subtracts credit notes', async () => {
    setup({
        invoices: [
            createInvoice({
                items: [
                    { units: 2, unitValue: 121, iva: '21' }, { units: 1, unitValue: 110.5, iva: '10.5' },
                    { units: 1, unitValue: 500, iva: 'Exento' }, { units: 1, unitValue: 300, iva: 'No gravado' },
                ],
            }),
            createInvoice({ invoiceType: 'B' }),
            createInvoice({ invoiceType: 'NOTA_CREDITO_A', items: [{ units: 1, unitValue: 60.5, iva: '21' }] }),
            createInvoice({ status: 'REJECTED' }),
            createInvoice({ status: 'PENDING' }),
            // De cuando era monotributista
            createInvoice({ invoiceType: 'C' }),
        ],
    })
    const { mono, registered } = await getOverview()
    // 42 + 10,5 + 21 - 10,5
    assert.equal(registered.monthVat, 63)
    assert.equal(mono.monthVat, null)
})

test('a responsable inscripto without invoices has zero VAT', async () => {
    setup()
    assert.equal((await getOverview()).registered.monthVat, 0)
})

test('the month is the one in Argentina', async () => {
    setup({
        invoices: [
            createInvoice({ date: '2026-11-30T00:00:00.000Z' }), createInvoice({ date: '2026-12-01T00:00:00.000Z' }),
            createInvoice({ date: '2026-12-31T00:00:00.000Z' }), createInvoice({ date: '2027-01-01T00:00:00.000Z' }),
        ],
    })
    // 31/12 a las 22 en Argentina: en UTC ya es enero
    assert.equal((await getOverview(new Date('2027-01-01T01:00:00.000Z'))).registered.monthVat, 42)
    assert.equal((await getOverview(new Date('2027-01-01T04:00:00.000Z'))).registered.monthVat, 21)
})

test('returns the VAT to declare, with its due date and purchases', async () => {
    setup({
        invoices: [
            createInvoice({ date: '2026-11-30T00:00:00.000Z' }), createInvoice(), createInvoice(),
            createInvoice({ date: '2027-01-04T00:00:00.000Z' }),
        ],
    })
    const now = new Date('2027-01-15T15:00:00.000Z')
    let { mono, registered } = await getOverview(now)
    assert.equal(mono.vatReturn, null)
    assert.deepEqual(registered.vatReturn, { period: '2026-12', dueDate: new Date('2027-01-20'), sales: 42, purchases: null })

    // La alícuota del CUIT sigue como estaba: con ella se factura
    assert.deepEqual([mono.vat, registered.vat], [21, 21])

    const updatedAt = new Date('2027-01-04T15:00:00.000Z')
    purchases = [
        { cuit: REGISTERED, period: '2026-12', amount: 30, source: 'ARCA', updatedAt },
        { cuit: REGISTERED, period: '2026-11', amount: 99, source: 'ARCA', updatedAt },
    ]
    registered = (await getOverview(now)).registered
    purchases = []
    assert.deepEqual(registered.vatReturn.purchases, { amount: 30, source: 'ARCA', updatedAt, complete: true })
})

test('counts every pending invoice and the ones rejected this month', async () => {
    setup({
        invoices: [
            createInvoice({ cuit: MONO, status: 'PENDING', date: '2026-08-01T00:00:00.000Z' }),
            createInvoice({ cuit: MONO, status: 'PENDING' }),
            // Las viejas no se pueden verificar
            createInvoice({ cuit: MONO, status: 'PENDING', version: 'v1' }),
            createInvoice({ cuit: MONO, status: 'REJECTED', date: '2026-11-30T00:00:00.000Z' }),
            createInvoice({ status: 'REJECTED' }),
            createInvoice(),
        ],
    })
    const { mono, registered } = await getOverview()
    assert.deepEqual([mono.pendingInvoices, mono.rejectedInvoices], [2, 0])
    assert.deepEqual([registered.pendingInvoices, registered.rejectedInvoices], [0, 1])
})

test('counts the recurring invoices to approve', async () => {
    setup()
    runs = [{ _id: MONO, count: 3 }, { _id: '64b000000000000000000009', count: 1 }]
    const { mono, registered } = await getOverview()
    runs = []
    assert.deepEqual([mono.invoicesToApprove, registered.invoicesToApprove], [3, 0])
})

test('returns when the certificate expires, also if another one cannot be read', async () => {
    setup({ registered: { certificate: 'not a certificate' } })
    const { mono, registered } = await getOverview()
    assert.equal(new Date(mono.certificateExpiresAt).getTime(), EXPIRATION.getTime())
    assert.equal(registered.certificateExpiresAt, null)
})

test('a delegation is pending until it is approved', async () => {
    setup({ mono: { delegated: true, certificate: undefined }, registered: { delegationRequestedAt: new Date() } })
    let overview = await getOverview()
    assert.equal(overview.mono.delegationPending, true)
    assert.equal(overview.mono.certificateExpiresAt, null)
    // Sigue facturando con su certificado
    assert.equal(overview.registered.delegationPending, false)

    // El certificado viejo queda guardado, pero ya no se usa
    setup({ mono: { delegated: true, delegationApprovedAt: new Date() } })
    overview = await getOverview()
    assert.equal(overview.mono.delegationPending, false)
    assert.equal(overview.mono.certificateExpiresAt, null)
})
