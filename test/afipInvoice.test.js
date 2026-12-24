import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import AFIPService from '../src/services/AFIPService'
import cuitModel from '../src/models/invoicer/Cuit'
import invoiceModel from '../src/models/invoicer/Invoice'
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
