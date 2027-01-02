import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import AFIPService from '../src/services/AFIPService'
import cuitModel from '../src/models/invoicer/Cuit'
import invoiceModel from '../src/models/invoicer/Invoice'
import salesAccountModel from '../src/models/invoicer/SalesAccount'
import BalanceService from '../src/services/balanceService'

// Servidor SOAP falso: guarda el XML recibido y responde lo que indique cada test.
let requestXml
let responseBody
let created
let updates

const envelope = (body) => `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${body}</soap:Body></soap:Envelope>`

const invoiceResponse = (content) => envelope(
    `<FECAESolicitarResponse xmlns="http://ar.gov.afip.dif.FEV1/"><FECAESolicitarResult>${content}</FECAESolicitarResult></FECAESolicitarResponse>`)

const approved = invoiceResponse(`<FeCabResp><Resultado>A</Resultado></FeCabResp>
    <FeDetResp><FECAEDetResponse><Resultado>A</Resultado><CAE>12345678901234</CAE><CAEFchVto>20270101</CAEFchVto></FECAEDetResponse></FeDetResp>`)
const rejected = invoiceResponse(`<FeCabResp><Resultado>R</Resultado></FeCabResp>
    <FeDetResp><FECAEDetResponse><Resultado>R</Resultado><Observaciones><Obs><Code>10016</Code><Msg>Numero incorrecto</Msg></Obs></Observaciones></FECAEDetResponse></FeDetResp>`)
const unauthorized = '<Errors><Err><Code>600</Code><Msg>ValidacionDeToken: No aparecio CUIT en lista de relaciones: 20111111112</Msg></Err></Errors>'

const invoiceData = (overrides) => ({
    number: '7',
    date: '2026-12-24T12:00:00.000Z',
    invoiceType: 'C',
    destinatary: 'Cliente',
    destinataryDocumentType: '80',
    destinataryDocument: '30111111118',
    destinataryVatCondition: 1,
    items: [{ description: 'Servicio', units: 1, unitValue: 121, iva: 21 }],
    status: 'PENDING',
    ...overrides,
})

const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
        requestXml = body
        res.setHeader('Content-Type', 'text/xml; charset=utf-8')
        res.setHeader('Connection', 'close')
        res.end(responseBody)
    })
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
server.unref()

process.env.AFIP_ENVIRONMENT = 'testing'
process.env.AFIP_SERVICE_TESTING = `http://127.0.0.1:${server.address().port}/`
cuitModel.findOne = async () => ({ _id: 'cuit', cuit: '20-11111111-2', salePoint: '00002', vat: 21 })
invoiceModel.create = async (data) => { created.push(data); return { ...data, _id: 'invoice' } }
invoiceModel.updateOne = async (_, data) => { updates.push(data) }
// La factura original no está en Facturama. Los controles con ella están en creditNotes.test.js
invoiceModel.find = async () => []
BalanceService.create = async () => {}

// Deja todo en cero y arma un servicio que recibe la respuesta indicada.
const createService = (response = approved) => {
    requestXml = undefined
    responseBody = response
    created = []
    updates = []
    const service = new AFIPService()
    service.getCuitToken = async () => ({ token: 'token', sign: 'sign' })
    return service
}

test('sends the VAT condition right after MonCotiz and before Iva', async () => {
    await createService().createAFIPInvoice('cuit', 'org', invoiceData({ invoiceType: 'A' }))
    assert.match(requestXml, /MonCotiz>\s*<(\w+:)?CondicionIVAReceptorId>1<\/(\w+:)?CondicionIVAReceptorId>\s*<(\w+:)?Iva>/)
    assert.equal(created[0].destinataryVatCondition, 1)
    assert.equal(updates[0].status, 'PROCESSED')
})

test('uses the same namespace prefix as its sibling fields', async () => {
    await createService().createAFIPInvoice('cuit', 'org', invoiceData())
    const prefixOf = (tag) => requestXml.match(new RegExp(`<(\\w+:)?${tag}>`))[1]
    assert.equal(prefixOf('CondicionIVAReceptorId'), prefixOf('MonCotiz'))
})

test('stores the default used for a DNI', async () => {
    await createService().createAFIPInvoice('cuit', 'org', invoiceData({ destinataryDocumentType: '96', destinataryVatCondition: undefined }))
    assert.equal(created[0].destinataryVatCondition, 5)
    assert.match(requestXml, /CondicionIVAReceptorId>5</)
})

test('sends an unidentified final consumer as document type 99 and number 0', async () => {
    await createService().createAFIPInvoice('cuit', 'org', invoiceData({
        invoiceType: 'B',
        destinatary: 'Consumidor Final',
        destinataryDocumentType: '99',
        destinataryDocument: '0',
        destinataryVatCondition: 5,
    }))
    assert.match(requestXml, /DocTipo>99</)
    assert.match(requestXml, /DocNro>0</)
    assert.match(requestXml, /CondicionIVAReceptorId>5</)
})

test('an unidentified final consumer is only accepted below the amount that ARCA sets', async () => {
    const issue = (unitValue, overrides) => createService().createAFIPInvoice('cuit', 'org', invoiceData({
        invoiceType: 'B',
        destinatary: 'Consumidor Final',
        destinataryDocumentType: '99',
        destinataryDocument: '0',
        destinataryVatCondition: 5,
        items: [{ description: 'Uno', units: 1, unitValue: unitValue - 100, iva: 21 }, { description: 'Dos', units: 1, unitValue: 100, iva: 'Exento' }],
        ...overrides,
    }))
    await issue(9999999.99)
    assert.equal(created.length, 1)
    for (const overrides of [{}, { invoiceType: 'C' }, { destinataryDocumentType: 99 }]) {
        await assert.rejects(issue(10000000, overrides), /no se puede facturar a Consumidor Final/)
        assert.equal(created.length, 0)
        assert.equal(requestXml, undefined)
    }
    await issue(10000000, { destinatary: 'Ana Pérez', destinataryDocumentType: '96', destinataryDocument: '30111222' })
    assert.equal(created.length, 1)
    await issue(10000000, { invoiceType: 'NOTA_CREDITO_B', asociatedInvoice: 12 })
    assert.equal(created.length, 1)
})

test('the origin is the channel of the sale, or the one indicated by who issues it', async () => {
    const { findOne } = salesAccountModel
    salesAccountModel.findOne = async () => ({})
    const saleOrder = { channel: 'mercadolibre', accountId: '1', orderId: '5', number: 5 }
    try {
        for (const [overrides, expected] of [
            [{}, 'MANUAL'],
            [{ origin: 'SPREADSHEET' }, 'SPREADSHEET'],
            [{ origin: 'MANUAL', saleOrder }, 'mercadolibre'],
            [{ origin: 'MANUAL', saleOrder, invoiceType: 'NOTA_CREDITO_C', asociatedInvoice: 12 }, 'MANUAL'],
        ]) {
            await createService().createAFIPInvoice('cuit', 'org', invoiceData(overrides))
            assert.equal(created[0].origin, expected, JSON.stringify(overrides))
        }
    } finally {
        salesAccountModel.findOne = findOne
    }
})

test('a credit note references the invoice it credits, not another credit note', async () => {
    for (const [letter, noteType, type] of [['A', 3, 1], ['B', 8, 6], ['C', 13, 11]]) {
        await createService().createAFIPInvoice('cuit', 'org', invoiceData({
            invoiceType: `NOTA_CREDITO_${letter}`,
            destinataryVatCondition: letter === 'B' ? 4 : 1,
            asociatedInvoice: 12,
        }))
        assert.match(requestXml, new RegExp(`CbteTipo>${noteType}<`))
        assert.match(requestXml, new RegExp(`CbteAsoc>\\s*<(\\w+:)?Tipo>${type}<[\\s\\S]*Nro>12<`))
        assert.equal(new invoiceModel(created[0]).asociatedInvoice, 12)
    }
})

test('a credit note can reference an invoice from a previous sale point', async () => {
    const note = (asociatedSalePoint) => invoiceData({ invoiceType: 'NOTA_CREDITO_C', asociatedInvoice: 12, asociatedSalePoint })
    const getSalePoints = () => [...requestXml.matchAll(/PtoVta>(\d+)</g)].map(([, salePoint]) => salePoint)
    await createService().createAFIPInvoice('cuit', 'org', note('00001'))
    assert.deepEqual(getSalePoints(), ['00002', '00001'])
    assert.equal(new invoiceModel(created[0]).asociatedSalePoint, '00001')

    await createService().createAFIPInvoice('cuit', 'org', note(undefined))
    assert.deepEqual(getSalePoints(), ['00002', '00002'])

    await assert.rejects(createService().createAFIPInvoice('cuit', 'org', note('1<')), /punto de venta/)
    assert.equal(created.length, 0)
})

test('stores the data of the CUIT and ignores an issuer sent by the client', async () => {
    await createService().createAFIPInvoice('cuit', 'org', invoiceData({ issuer: { salePoint: '00009', fullname: 'Otro' } }))
    const { issuer } = new invoiceModel(created[0]).toJSON()
    assert.deepEqual(issuer, { salePoint: '00002', vat: 21 })
})

test('does not save or send a credit note without its invoice', async () => {
    await assert.rejects(
        createService().createAFIPInvoice('cuit', 'org', invoiceData({ invoiceType: 'NOTA_CREDITO_C' })),
        /a qué factura corresponde/,
    )
    assert.equal(created.length, 0)
    assert.equal(requestXml, undefined)
})

// Medianoche UTC es un día elegido en el calendario; con hora, vale el día que era en Argentina
for (const timezone of ['UTC', 'America/Argentina/Buenos_Aires']) {
    test(`uses the Argentine day with the server in ${timezone}`, async () => {
        const originalTimezone = process.env.TZ
        process.env.TZ = timezone
        try {
            for (const [date, day] of [
                ['2026-12-24T00:00:00.000Z', '24'],
                ['2026-12-24T18:00:00.000Z', '24'],
                ['2026-12-25T01:00:00.000Z', '24'],
                ['2026-12-25T03:00:00.000Z', '25'],
            ]) {
                await createService().createAFIPInvoice('cuit', 'org', invoiceData({ date }))
                for (const tag of ['CbteFch', 'FchServDesde', 'FchServHasta', 'FchVtoPago']) {
                    assert.match(requestXml, new RegExp(`${tag}>202612${day}<`))
                }
                assert.equal(new Date(created[0].date).toISOString(), `2026-12-${day}T00:00:00.000Z`)
            }
            await createService().createAFIPInvoice('cuit', 'org', invoiceData({
                startDate: '2026-12-01T00:00:00.000Z',
                endDate: '2026-12-31T00:00:00.000Z',
            }))
            assert.match(requestXml, /FchServDesde>20261201</)
            assert.match(requestXml, /FchServHasta>20261231</)
        } finally {
            if (originalTimezone === undefined) delete process.env.TZ
            else process.env.TZ = originalTimezone
        }
    })
}

test('does not save or send an invoice without the VAT condition', async () => {
    await assert.rejects(
        createService().createAFIPInvoice('cuit', 'org', invoiceData({ destinataryVatCondition: undefined })),
        /Indicá la condición frente al IVA/,
    )
    assert.equal(created.length, 0)
    assert.equal(requestXml, undefined)
})

test('marks the invoice as rejected with the observations from AFIP', async () => {
    await assert.rejects(createService(rejected).createAFIPInvoice('cuit', 'org', invoiceData()), /Numero incorrecto/)
    assert.deepEqual(updates, [{ status: 'REJECTED', reason: 'Numero incorrecto' }])
})

test('marks the invoice as rejected when AFIP only returns errors', async () => {
    await assert.rejects(createService(invoiceResponse(unauthorized)).createAFIPInvoice('cuit', 'org', invoiceData()), /lista de relaciones/)
    assert.equal(updates[0].status, 'REJECTED')
})

test('returns the next invoice number, or the AFIP error', async () => {
    const lastInvoice = (content) => envelope(
        `<FECompUltimoAutorizadoResponse xmlns="http://ar.gov.afip.dif.FEV1/"><FECompUltimoAutorizadoResult>${content}</FECompUltimoAutorizadoResult></FECompUltimoAutorizadoResponse>`)
    const found = lastInvoice('<PtoVta>2</PtoVta><CbteTipo>11</CbteTipo><CbteNro>41</CbteNro>')
    assert.equal(await createService(found).getNextInvoiceNumber('cuit', 'org', 'C'), 42)
    const denied = lastInvoice(`<PtoVta>0</PtoVta><CbteTipo>0</CbteTipo><CbteNro>0</CbteNro>${unauthorized}`)
    await assert.rejects(createService(denied).getNextInvoiceNumber('cuit', 'org', 'C'), /lista de relaciones/)
})

// Ventas de un canal
const sale = { channel: 'tiendanube', accountId: '1', orderId: '5', number: 105 }
const pending = (overrides) => ({
    ...invoiceData(), _id: 'invoice', number: 7, saleKey: 'tiendanube:1:5', createdAt: new Date(Date.now() - 180000), ...overrides,
})
const lookup = (content) => envelope(
    `<FECompConsultarResponse xmlns="http://ar.gov.afip.dif.FEV1/"><FECompConsultarResult>${content}</FECompConsultarResult></FECompConsultarResponse>`)
const issued = ({ total = 121, document = 30111111118 } = {}) => lookup(
    `<ResultGet><DocNro>${document}</DocNro><ImpTotal>${total}</ImpTotal><CodAutorizacion>123</CodAutorizacion><FchVto>20270101</FchVto></ResultGet>`)
const lookupError = (code) => lookup(`<Errors><Err><Code>${code}</Code><Msg>Error ${code}</Msg></Err></Errors>`)

const connectAccount = (connected) => { salesAccountModel.findOne = async () => (connected ? { accountId: '1' } : null) }

test('links the invoice to the sale and ignores a sale key sent by the client', async () => {
    connectAccount(true)
    await createService().createAFIPInvoice('cuit', 'org', invoiceData({ saleOrder: sale, saleKey: 'fake' }))
    assert.equal(created[0].saleKey, 'tiendanube:1:5')
    assert.deepEqual(created[0].saleOrder, sale)
    await createService().createAFIPInvoice('cuit', 'org', invoiceData({ saleKey: 'fake' }))
    assert.equal(created[0].saleKey, undefined)
})

test('the same payment has the same key in every channel', async () => {
    connectAccount(true)
    const getKeys = async (saleOrder, organization = 'org') => {
        await createService().createAFIPInvoice('cuit', organization, invoiceData({ saleOrder, paymentKeys: ['fake'] }))
        return created[0].paymentKeys
    }
    const payment = { channel: 'mercadopago', accountId: '1', orderId: '123456789', number: 123456789 }
    assert.deepEqual(await getKeys(payment), ['org:123456789'])
    assert.deepEqual(await getKeys({ ...sale, paymentIds: ['123456789', '123456789'] }), ['org:123456789'])
    assert.deepEqual(await getKeys({ ...sale, paymentIds: ['123456789'] }, 'other'), ['other:123456789'])
    // En Mercado Pago no se le cree al navegador. Sin cobros no se guarda una lista vacía
    assert.deepEqual(await getKeys({ ...payment, paymentIds: ['5'] }), ['org:123456789'])
    for (const paymentIds of [undefined, [], [''], [{ $ne: 1 }]]) assert.equal(await getKeys({ ...sale, paymentIds }), undefined)
    assert.equal(await getKeys(undefined), undefined)
})

test('does not issue an invoice for a sale from an account of another CUIT', async () => {
    connectAccount(false)
    await assert.rejects(createService().createAFIPInvoice('cuit', 'org', invoiceData({ saleOrder: sale })), /no está conectada/)
    assert.equal(created.length, 0)
    assert.equal(requestXml, undefined)
})

test('does not send a sale that already has an invoice', async () => {
    connectAccount(true)
    const service = createService()
    const { create } = invoiceModel
    invoiceModel.create = async () => { throw Object.assign(new Error('E11000'), { code: 11000 }) }
    try {
        await assert.rejects(service.createAFIPInvoice('cuit', 'org', invoiceData({ saleOrder: sale })), /Esta venta ya tiene una factura/)
    } finally {
        invoiceModel.create = create
    }
    assert.equal(requestXml, undefined)
})

test('a rejection frees the sale', async () => {
    connectAccount(true)
    await assert.rejects(createService(rejected).createAFIPInvoice('cuit', 'org', invoiceData({ saleOrder: sale })))
    assert.deepEqual(updates, [{ status: 'REJECTED', reason: 'Numero incorrecto', $unset: { saleKey: 1, paymentKeys: 1 } }])
})

test('a discount lowers the total and the VAT', async () => {
    await createService().createAFIPInvoice('cuit', 'org', invoiceData({
        invoiceType: 'B',
        destinataryDocumentType: '96',
        destinataryVatCondition: 5,
        items: [
            { description: 'Remera', units: 3, unitValue: 33.33, iva: 21 },
            { description: 'Descuento', units: 1, unitValue: -10.1, iva: 21 },
            { description: 'Envío', units: 1, unitValue: 50.2, iva: 21 },
        ],
    }))
    assert.match(requestXml, /ImpTotal>140\.09</)
    const [net, vat] = ['ImpNeto', 'ImpIVA'].map((tag) => Number(requestXml.match(new RegExp(`${tag}>([\\d.]+)<`))[1]))
    assert.equal(Math.round((net + vat) * 100), 14009)
})

test('exempt and untaxed items count as billed, both when issuing and when verifying', async () => {
    const items = [
        { description: 'Uno', units: 1, unitValue: 121, iva: 21 },
        { description: 'Dos', units: 2, unitValue: 25, iva: 'Exento' },
        { description: 'Tres', units: 1, unitValue: 30, iva: 'No gravado' },
    ]
    const balances = []
    const { create } = BalanceService
    const { updateOne } = invoiceModel
    BalanceService.create = async ({ amount }) => { balances.push(amount) }
    try {
        await createService().createAFIPInvoice('cuit', 'org', invoiceData({ invoiceType: 'B', destinataryVatCondition: 5, items }))
        assert.match(requestXml, /ImpTotal>201</)
        await createService().createAFIPInvoice('cuit', 'org', invoiceData({
            invoiceType: 'NOTA_CREDITO_B', destinataryVatCondition: 5, items, asociatedInvoice: 7,
        }))

        invoiceModel.findOne = async () => pending({ items })
        const service = createService(issued({ total: 201 }))
        invoiceModel.updateOne = async () => ({ modifiedCount: 1 })
        assert.equal(await service.verifyInvoice('cuit', 'org', 'invoice'), 'PROCESSED')
        assert.deepEqual(balances, [201, -201, 201])
    } finally {
        BalanceService.create = create
        invoiceModel.updateOne = updateOne
    }
})

test('verifying a pending invoice asks AFIP whether it was issued', async () => {
    const verify = async (response, invoice = pending()) => {
        invoiceModel.findOne = async () => invoice
        const service = createService(response)
        invoiceModel.updateOne = async (_, data) => { updates.push(data); return { modifiedCount: 1 } }
        return service.verifyInvoice('cuit', 'org', 'invoice')
    }
    const balances = []
    const { create } = BalanceService
    BalanceService.create = async ({ amount }) => { balances.push(amount) }
    try {
        assert.equal(await verify(issued()), 'PROCESSED')
        assert.match(requestXml, /CbteTipo>11<[\s\S]*CbteNro>7</)
        assert.deepEqual(updates, [{ status: 'PROCESSED', cae: '123', caeExpirationDate: '20270101' }])
        assert.deepEqual(balances, [121])
        assert.match(requestXml, /PtoVta>00002</)

        // Se emitió antes de cambiar el punto de venta del CUIT
        await verify(lookupError(602), pending({ issuer: { salePoint: '00001' } }))
        assert.match(requestXml, /PtoVta>00001</)

        // No existe, o el número lo usó otra factura
        for (const response of [lookupError(602), issued({ total: 50 }), issued({ document: 1 })]) {
            assert.equal(await verify(response), 'REJECTED')
            assert.deepEqual(updates[0].$unset, { saleKey: 1, paymentKeys: 1 })
        }

        // Sin una respuesta clara la venta sigue ocupada
        await assert.rejects(verify(lookupError(600)), /Error 600/)
        await assert.rejects(verify(lookup('')), /no respondió/)
        await assert.rejects(verify(issued(), pending({ createdAt: new Date() })), /Esperá dos minutos/)
        assert.equal(await verify(issued(), pending({ status: 'PROCESSED' })), 'PROCESSED')
        assert.equal(updates.length, 0)
        assert.deepEqual(balances, [121])
    } finally {
        BalanceService.create = create
    }
})
