import test from 'node:test'
import assert from 'node:assert/strict'

process.env.MAIL_FROM = 'no-responder@ejemplo.com'

const { default: nodemailer } = await import('nodemailer')
let sent
let mailFails
nodemailer.createTransport = () => ({
    sendMail: async (mail) => {
        if (mailFails) throw new Error('smtp down')
        sent.push(mail)
    },
})

const { default: MonotributoAlertService } = await import('../src/services/monotributoAlertService')
const { default: BalanceService } = await import('../src/services/balanceService')
const { default: CuitController } = await import('../src/controllers/invoicer/cuit')
const { default: AFIPService } = await import('../src/services/AFIPService')
const { default: balanceModel } = await import('../src/models/invoicer/Balance')
const { default: cuitModel } = await import('../src/models/invoicer/Cuit')
const { default: invoiceModel } = await import('../src/models/invoicer/Invoice')
const { default: userModel } = await import('../src/models/User')
const { monotributoLimits } = await import('../src/constants/AFIP')

const OWNER = 'org-owner'
const LIMIT = monotributoLimits.B
let cuit
let percent
let totalReads

// Lo que hace Mongo con los filtros que usa el servicio
const matches = ({ monotributoAlerted: condition, $or, organization }) => {
    if (organization && organization !== OWNER) return false
    if ($or) return $or.some((option) => matches(option))
    const value = cuit.monotributoAlerted
    if (condition === undefined) return true
    if (condition === null) return value == null
    if (typeof condition === 'number') return value === condition
    if ('$gt' in condition) return value > condition.$gt
    return value < condition.$lt
}
const apply = ({ $set, $unset = {}, ...update }) => {
    Object.assign(cuit, update, $set)
    Object.keys($unset).forEach((key) => { delete cuit[key] })
}
cuitModel.updateOne = async (filter, update) => {
    if (!matches(filter)) return { matchedCount: 0 }
    apply(update)
    return { matchedCount: 1 }
}
cuitModel.findOneAndUpdate = async (filter, update) => {
    if (!matches(filter)) return null
    const previous = { ...cuit }
    apply(update)
    return previous
}
cuitModel.findOne = ({ organization }) => ({
    select: async () => (organization === OWNER ? { _id: 'c1', toJSON: () => ({ ...cuit }) } : null),
})
invoiceModel.updateMany = async () => {}
userModel.find = async ({ organization }) => (organization === OWNER ? [{ email: 'ana@ejemplo.com' }, { email: 'beto@ejemplo.com' }] : [])
const { getLastYearTotal } = BalanceService
BalanceService.getLastYearTotal = async () => { totalReads += 1; return (LIMIT * percent) / 100 }

const setup = (overrides) => {
    sent = []
    mailFails = false
    percent = 0
    totalReads = 0
    cuit = {
        _id: 'c1', organization: OWNER, fullname: 'Ana', cuit: '20-11111111-2', registerType: 'MONOTRIBUTO',
        monotributoCategory: 'B', monotributoAlerts: [80, 100], ...overrides,
    }
}
// Factura hasta llegar a ese porcentaje del tope
const billUpTo = async (next) => {
    const added = (LIMIT * (next - percent)) / 100
    percent = next
    await MonotributoAlertService.check({ ...cuit }, added)
}
// Pasan los meses: baja lo facturado sin que nadie facture
const wait = (next) => { percent = next }

test('sends one email for each alert to every user of the organization', async () => {
    setup()
    await billUpTo(79.9)
    assert.equal(sent.length, 0)
    await billUpTo(84.7)
    await billUpTo(90)
    assert.equal(sent.length, 1)
    const [mail] = sent
    assert.deepEqual(mail.to, ['ana@ejemplo.com', 'beto@ejemplo.com'])
    assert.equal(mail.subject, 'Ana: 84% del tope de la categoría B de Monotributo')
    assert.match(mail.text, /Ana \(CUIT 20-11111111-2\) ya facturó el 84%/)
    assert.match(mail.text, /Tope de la categoría B: \$ 17\.595\.182,74/)
    assert.match(mail.text, /recategorizarte/)

    await billUpTo(103)
    await billUpTo(120)
    assert.equal(sent.length, 2)
    assert.match(sent[1].subject, /103%/)
})

test('an invoice that reaches several alerts sends a single email', async () => {
    setup()
    await billUpTo(110)
    assert.equal(sent.length, 1)
    assert.equal(cuit.monotributoAlerted, 100)
})

test('two invoices at the same time send a single email', async () => {
    setup()
    percent = 85
    await Promise.all([MonotributoAlertService.check({ ...cuit }, 1), MonotributoAlertService.check({ ...cuit }, 1)])
    assert.equal(sent.length, 1)
})

test('an alert is sent again only after billing went well below it', async () => {
    setup()
    await billUpTo(82)
    await billUpTo(77)
    await billUpTo(83)
    assert.equal(sent.length, 1)
    // Con una nota de crédito
    await billUpTo(70)
    await billUpTo(81)
    assert.equal(sent.length, 2)
    // Solo con el paso de los meses
    wait(60)
    await billUpTo(85)
    assert.equal(sent.length, 3)
})

test('dropping below 100% does not repeat the 80% alert', async () => {
    setup()
    await billUpTo(101)
    await billUpTo(90)
    assert.equal(cuit.monotributoAlerted, 80)
    await billUpTo(92)
    assert.equal(sent.length, 1)
    await billUpTo(100)
    assert.equal(sent.length, 2)
})

test('a failed email is retried with the next invoice', async () => {
    setup()
    mailFails = true
    await billUpTo(85)
    assert.equal(sent.length, 0)
    mailFails = false
    await billUpTo(86)
    assert.equal(sent.length, 1)
})

test('the last category warns about leaving the Monotributo', async () => {
    setup({ monotributoCategory: 'K' })
    percent = 800
    await MonotributoAlertService.check({ ...cuit })
    assert.match(sent[0].text, /quedás fuera del Monotributo/)
})

test('does nothing without a category, without alerts or for a responsable inscripto', async () => {
    for (const overrides of [
        { monotributoCategory: undefined }, { monotributoCategory: null }, { monotributoAlerts: [] }, { registerType: 'RESPONSABLE_INSCRIPTO' },
    ]) {
        setup(overrides)
        await billUpTo(150)
        assert.equal(sent.length, 0)
        assert.equal(totalReads, 0)
    }
})

test('an error does not reach whoever issued the invoice', async () => {
    setup()
    const { getLastYearTotal: stub } = BalanceService
    BalanceService.getLastYearTotal = async () => { throw new Error('sin conexión') }
    try {
        await MonotributoAlertService.check({ ...cuit }, 1)
        await MonotributoAlertService.sync({ ...cuit })
    } finally {
        BalanceService.getLastYearTotal = stub
    }
})

const call = async (action, body, organization = OWNER) => {
    const res = {
        locals: { user: { organization } },
        status(code) { this.statusCode = code; return this },
        json(data) { this.body = data; return this },
    }
    await action({ params: { id: 'c1' }, body }, res)
    return res
}
const save = (monotributoAlerts, organization) => call(CuitController.updateMonotributoAlerts, { monotributoAlerts }, organization)

test('saves the alerts sorted, without sending the ones already reached', async () => {
    setup()
    percent = 75
    const res = await save([90, 70, 70, 100])
    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.body.monotributoAlerts, [70, 90, 100])
    await billUpTo(76)
    assert.equal(sent.length, 0)
    await billUpTo(91)
    assert.equal(sent.length, 1)

    assert.deepEqual((await save([])).body.monotributoAlerts, [])
    await billUpTo(120)
    assert.equal(sent.length, 1)
})

test('rejects invalid alerts', async () => {
    setup()
    for (const value of [undefined, null, 80, '80', ['80'], [0], [101], [80.5], [-1], [null], { 0: 80 }, [10, 20, 30, 40, 50, 60]]) {
        const res = await save(value)
        assert.equal(res.statusCode, 400, JSON.stringify(value))
        assert.ok(res.body.message)
    }
    assert.deepEqual(cuit.monotributoAlerts, [80, 100])
    setup({ registerType: 'RESPONSABLE_INSCRIPTO' })
    assert.equal((await save([80])).statusCode, 400)
})

test('does not change a CUIT from another organization', async () => {
    setup()
    assert.equal((await save([50], 'org-other')).statusCode, 404)
    assert.deepEqual(cuit.monotributoAlerts, [80, 100])
})

test('changing the category updates the alerts already reached without sending an email', async () => {
    setup()
    await billUpTo(85)
    // El porcentaje pasa a ser del tope de la C
    await call(CuitController.updateMonotributoCategory, { monotributoCategory: 'C' })
    assert.equal(cuit.monotributoAlerted, 0)

    const data = { fullname: 'Ana', address: 'Calle 1', registerType: 'MONOTRIBUTO', salePoint: '00002', initAct: '2020-03-01T00:00:00.000Z', vat: 21 }
    assert.equal((await call(CuitController.updateCuit, { ...data, monotributoCategory: 'B' })).statusCode, 200)
    assert.equal(cuit.monotributoAlerted, 80)
    assert.equal(sent.length, 1)

    await call(CuitController.updateCuit, { ...data, registerType: 'RESPONSABLE_INSCRIPTO' })
    assert.equal('monotributoAlerted' in cuit, false)
})

test('issuing an invoice or a credit note checks the alerts with its amount', async () => {
    const { check } = MonotributoAlertService
    const { create } = BalanceService
    const { findOne } = cuitModel
    const checked = []
    MonotributoAlertService.check = async ({ _id }, added) => { checked.push([_id, added]) }
    BalanceService.create = async () => {}
    cuitModel.findOne = async () => ({ _id: 'c1', cuit: '20-11111111-2', salePoint: '00002', vat: 21 })
    invoiceModel.find = async () => []
    invoiceModel.create = async (data) => ({ ...data, _id: 'invoice' })
    invoiceModel.updateOne = async () => ({ modifiedCount: 1 })
    try {
        const service = new AFIPService()
        service.getCuitToken = async () => ({ token: 'token', sign: 'sign' })
        service.soapClient = {
            FECAESolicitarAsync: async () => [{ FECAESolicitarResult: { FeCabResp: { Resultado: 'A' }, FeDetResp: { FECAEDetResponse: [{ CAE: '1' }] } } }],
        }
        const data = {
            number: '7', date: '2026-12-24T00:00:00.000Z', destinatary: 'Cliente', destinataryDocumentType: '80',
            destinataryDocument: '30111111118', destinataryVatCondition: 1, items: [{ description: 'Servicio', units: 1, unitValue: 121, iva: 21 }],
        }
        await service.createAFIPInvoice('c1', OWNER, { ...data, invoiceType: 'C' })
        await service.createAFIPInvoice('c1', OWNER, { ...data, invoiceType: 'NOTA_CREDITO_C', asociatedInvoice: 7 })
        assert.deepEqual(checked, [['c1', 121], ['c1', -121]])
    } finally {
        MonotributoAlertService.check = check
        BalanceService.create = create
        cuitModel.findOne = findOne
    }
})

test('a CUIT saved before the alerts existed has the default ones', () => {
    assert.deepEqual(cuitModel.hydrate({ _id: '64b000000000000000000003' }).toJSON().monotributoAlerts, [80, 100])
    assert.deepEqual(cuitModel.hydrate({ _id: '64b000000000000000000003', monotributoAlerts: [] }).toJSON().monotributoAlerts, [])
})

test('adds up the last 12 months of the CUIT', async () => {
    let pipeline
    balanceModel.aggregate = async (stages) => { pipeline = stages; return [{ total: 150 }] }
    const id = cuitModel.hydrate({ _id: '64b000000000000000000003' })._id
    assert.equal(await getLastYearTotal(id), 150)
    assert.equal(pipeline[0].$match.cuit, '64b000000000000000000003')
    const months = (Date.now() - pipeline[0].$match.date.$gte) / (30.44 * 86400000)
    assert.equal(Math.round(months), 12)
    balanceModel.aggregate = async () => []
    assert.equal(await getLastYearTotal(id), 0)
})
