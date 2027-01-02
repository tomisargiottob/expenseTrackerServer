import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import express from 'express'

process.env.MAIL_USER = 'usuario-smtp'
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

const { default: AFIPService } = await import('../src/services/AFIPService')
const { default: cuitModel } = await import('../src/models/invoicer/Cuit')
const { default: invoiceModel } = await import('../src/models/invoicer/Invoice')
const { default: invoiceBatchModel } = await import('../src/models/invoicer/InvoiceBatch')
const { default: InvoiceController } = await import('../src/controllers/invoicer/invoices')
const { default: InvoiceDeliveryService } = await import('../src/services/invoiceDeliveryService')

let invoice
let issued

const setup = (overrides) => {
    sent = []
    issued = []
    mailFails = false
    invoice = {
        _id: 'invoice', cuit: 'cuit', status: 'PROCESSED', version: 'v2', number: 7, invoiceType: 'B', cae: 12345678901234,
        caeExpirationDate: '20260115', date: new Date('2026-01-05T00:00:00.000Z'), destinatary: 'Cliente',
        destinataryDocumentType: '99', destinataryDocument: '0', destinataryVatCondition: 5,
        items: [{ description: 'Servicio', units: 1, unitValue: 121, iva: '21' }],
        ...overrides,
    }
}

const cuit = {
    _id: 'cuit', fullname: 'Emisor S.A.', cuit: '20-11111111-2', address: 'Calle 1', salePoint: '00002', vat: 21,
    registerType: 'RESPONSABLE_INSCRIPTO', initAct: new Date('2020-03-01T00:00:00.000Z'),
}
cuitModel.findOne = ({ organization, _id }) => ({
    select: async () => (organization === 'org' && _id === 'cuit' ? { ...cuit, toJSON: () => cuit } : null),
})
invoiceBatchModel.exists = async () => null
invoiceModel.findOne = async ({ _id, cuit: cuitId }) =>
    (_id === invoice._id && cuitId === invoice.cuit ? { toJSON: () => ({ ...invoice }) } : null)
// Lo mismo que hace Mongo con el filtro de sendByEmail: solo encuentra la factura si no se envió recién
invoiceModel.findOneAndUpdate = async ({ $or }, update) => {
    if (invoice.mailSentAt && !(invoice.mailSentAt < $or[1].mailSentAt.$lt)) return null
    const previous = { ...invoice }
    Object.assign(invoice, update)
    return previous
}
invoiceModel.updateOne = async (_, { $unset = {}, ...update }) => {
    Object.assign(invoice, update)
    Object.keys($unset).forEach((key) => { delete invoice[key] })
}
// La factura que devuelve no tiene el CAE, como la real
AFIPService.prototype.createAFIPInvoice = async (cuitId, organization, data) => {
    issued.push(data)
    return [{ _id: 'invoice' }, cuit]
}

const app = express()
app.use(express.json())
app.use((req, res, next) => { res.locals.user = { organization: req.header('x-organization') || 'org' }; next() })
app.post('/:id/invoices', InvoiceController.createInvoice)
app.get('/:id/invoices/:invoiceId/pdf', InvoiceController.getInvoicePdf)
app.post('/:id/invoices/:invoiceId/email', InvoiceController.sendInvoiceEmail)
const server = app.listen(0, '127.0.0.1')
await new Promise((resolve) => server.once('listening', resolve))
server.unref()

const request = (method, path, data, headers) => new Promise((resolve, reject) => {
    const req = http.request(`http://127.0.0.1:${server.address().port}${path}`, {
        method, headers: { 'Content-Type': 'application/json', Connection: 'close', ...headers },
    }, (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
            const body = Buffer.concat(chunks)
            const isJson = res.headers['content-type'].includes('json')
            resolve({ status: res.statusCode, headers: res.headers, body: isJson ? JSON.parse(body) : body })
        })
    })
    req.on('error', reject)
    req.end(data && JSON.stringify(data))
})
const send = (to, headers) => request('POST', '/cuit/invoices/invoice/email', { to }, headers)
const create = (mailTo) => request('POST', '/cuit/invoices', { invoiceData: { invoiceType: 'B', mailTo } })

test('an invoice issued before editing the CUIT keeps its data', async () => {
    setup()
    const current = await InvoiceDeliveryService.getApprovedInvoice('org', 'cuit', 'invoice')
    assert.equal(current.cuit.salePoint, '00002')

    setup({ issuer: { fullname: 'Emisor Viejo', address: 'Calle vieja', salePoint: '00001' } })
    const previous = await InvoiceDeliveryService.getApprovedInvoice('org', 'cuit', 'invoice')
    assert.equal(previous.cuit.address, 'Calle vieja')
    assert.equal(previous.cuit.cuit, '20-11111111-2')
    const { fileName } = await InvoiceDeliveryService.getPdf('org', 'cuit', 'invoice')
    assert.equal(fileName, 'Factura B 00001-00000007 Emisor Viejo.pdf')
})

test('sends the PDF from Facturama and saves who received it', async () => {
    setup()
    const { status, body } = await send(' cliente@ejemplo.com ')
    assert.equal(status, 200)
    assert.equal(body.mailTo, 'cliente@ejemplo.com')
    assert.equal(invoice.mailTo, 'cliente@ejemplo.com')
    assert.equal(invoice.mailSentAt.toISOString(), body.mailSentAt)

    const [mail] = sent
    assert.equal(mail.to, 'cliente@ejemplo.com')
    assert.deepEqual(mail.from, { name: 'Emisor S.A. (vía Facturama)', address: 'no-responder@ejemplo.com' })
    assert.equal(mail.subject, 'Factura B de Emisor S.A.')
    assert.match(mail.text, /^Hola:\n/)
    assert.match(mail.text, /Factura B N° 00002-00000007\nFecha: 05\/01\/2026\nTotal: \$ 121,00/)
    assert.equal(mail.attachments[0].filename, 'Factura B 00002-00000007 Emisor S.A.pdf')
    assert.equal(mail.attachments[0].content.subarray(0, 5).toString(), '%PDF-')
})

test('the message of the invoice goes in the body, also when it is sent again', async () => {
    setup({ mailMessage: 'Gracias por tu pago.\nHasta el mes que viene.' })
    await send('cliente@ejemplo.com')
    assert.match(sent[0].text, /^Hola:\n\nGracias por tu pago\.\nHasta el mes que viene\.\n\nTe enviamos adjunto/)
    invoice.mailSentAt = new Date(0)
    await send('otro@ejemplo.com')
    assert.match(sent[1].text, /Gracias por tu pago/)

    setup()
    await send('cliente@ejemplo.com')
    assert.match(sent[0].text, /^Hola:\n\nTe enviamos adjunto/)
})

test('the browser cannot set the messages or the origin of an invoice', async () => {
    setup()
    const invoiceData = { invoiceType: 'B', footerNote: 'a'.repeat(5000), mailMessage: 'texto', origin: 'RECURRING' }
    assert.equal((await request('POST', '/cuit/invoices', { invoiceData })).status, 200)
    assert.deepEqual([issued[0].footerNote, issued[0].mailMessage, issued[0].origin], [undefined, undefined, 'MANUAL'])
})

test('greets an identified customer by name', async () => {
    setup({ destinatary: 'Juana Pérez', destinataryDocumentType: '96', destinataryDocument: '30111222' })
    await send('cliente@ejemplo.com')
    assert.match(sent[0].text, /^Hola, Juana Pérez:\n/)
})

test('rejects invalid addresses, including several at once', async () => {
    for (const to of [undefined, '', 'cliente', 'a@ejemplo.com,b@ejemplo.com', 'x,a@ejemplo.com', 'X <a@ejemplo.com>', ['a@ejemplo.com'], { a: 1 }]) {
        setup()
        assert.equal((await send(to)).status, 400, JSON.stringify(to))
        assert.equal(sent.length, 0)
    }
})

test('does not send or show an invoice of another organization, or one that is not approved', async () => {
    setup()
    assert.equal((await send('cliente@ejemplo.com', { 'x-organization': 'other' })).status, 404)
    assert.equal((await request('GET', '/cuit/invoices/invoice/pdf', undefined, { 'x-organization': 'other' })).status, 404)
    for (const overrides of [{ status: 'PENDING', cae: undefined }, { status: 'REJECTED', cae: undefined }, { version: 'v1' }]) {
        setup(overrides)
        assert.equal((await send('cliente@ejemplo.com')).status, 400)
        assert.equal((await request('GET', '/cuit/invoices/invoice/pdf')).status, 400)
    }
    assert.equal(sent.length, 0)
})

test('waits a minute before sending the same invoice again', async () => {
    setup()
    const statuses = (await Promise.all([send('cliente@ejemplo.com'), send('cliente@ejemplo.com')])).map(({ status }) => status)
    assert.deepEqual(statuses.sort(), [200, 400])
    assert.equal(sent.length, 1)
    invoice.mailSentAt = new Date(Date.now() - 61000)
    assert.equal((await send('otro@ejemplo.com')).status, 200)
    assert.equal(sent.length, 2)
})

test('a failed email is not recorded as sent and can be retried', async () => {
    setup()
    mailFails = true
    const { status, body } = await send('cliente@ejemplo.com')
    assert.equal(status, 400)
    assert.match(body.message, /No pudimos enviar el correo/)
    assert.equal(invoice.mailSentAt, undefined)

    const mailSentAt = new Date('2026-01-06T00:00:00.000Z')
    Object.assign(invoice, { mailSentAt, mailTo: 'anterior@ejemplo.com' })
    await send('cliente@ejemplo.com')
    assert.equal(invoice.mailSentAt, mailSentAt)
    assert.equal(invoice.mailTo, 'anterior@ejemplo.com')

    mailFails = false
    assert.equal((await send('cliente@ejemplo.com')).status, 200)
})

test('issues the invoice and sends it only if there is an address', async () => {
    setup()
    assert.equal((await create(undefined)).status, 200)
    assert.equal((await create('')).status, 200)
    assert.equal(sent.length, 0)
    const { body } = await create(' cliente@ejemplo.com')
    assert.equal(body.mailError, undefined)
    assert.equal(issued[2].mailTo, 'cliente@ejemplo.com')
    assert.equal(sent.length, 1)
})

test('does not issue an invoice with an invalid address', async () => {
    setup()
    const { status, body } = await create('cliente')
    assert.equal(status, 400)
    assert.equal(body.message, 'El correo electrónico no es válido')
    assert.equal(issued.length, 0)
})

test('an issued invoice is not reported as failed when only the email fails', async () => {
    setup()
    mailFails = true
    const { status, body } = await create('cliente@ejemplo.com')
    assert.equal(status, 200)
    assert.equal(issued.length, 1)
    assert.match(body.mailError, /La factura se emitió/)
})

test('downloads the PDF', async () => {
    setup()
    const { status, headers, body } = await request('GET', '/cuit/invoices/invoice/pdf')
    assert.equal(status, 200)
    assert.match(headers['content-type'], /application\/pdf/)
    assert.equal(body.subarray(0, 5).toString(), '%PDF-')
})
