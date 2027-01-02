import test from 'node:test'
import assert from 'node:assert/strict'

process.env.MAIL_USER = 'usuario-smtp'
const { default: nodemailer } = await import('nodemailer')
let sent
nodemailer.createTransport = () => ({ sendMail: async (mail) => { sent.push(mail) } })

const { default: CuitController } = await import('../src/controllers/invoicer/cuit')
const { default: InvoiceDeliveryService } = await import('../src/services/invoiceDeliveryService')
const { default: cuitModel } = await import('../src/models/invoicer/Cuit')
const { default: invoiceModel } = await import('../src/models/invoicer/Invoice')
const { createInvoicePdf, getInvoiceDefinition } = await import('../src/services/invoicePdf')

// JPEG de 4 x 2
const LOGO = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABsSFBcUERsXFhceHBsgKEIrKCUlKFE6PTBCYFVlZF9VXVtqeJmBanGQc1tdhbWGkJ6jq62rZ4C8ybqmx5moq6T/2wBDARweHigjKE4rK06kbl1upKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKT/wAARCAACAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAP/xAAYEAEAAwEAAAAAAAAAAAAAAAAAAQNDcv/EABUBAQEAAAAAAAAAAAAAAAAAAAME/8QAFREBAQAAAAAAAAAAAAAAAAAAAAH/2gAMAwEAAhEDEQA/ALUadyAKq3//2Q=='
const data = {
    fullname: 'Emisor S.A.', cuit: '20-11111111-2', address: 'Calle 1', salePoint: '00002', vat: 21,
    registerType: 'RESPONSABLE_INSCRIPTO', initAct: new Date('2020-03-01T00:00:00.000Z'),
}
const invoice = (overrides) => ({
    _id: 'invoice', cuit: 'cuit', status: 'PROCESSED', version: 'v2', date: new Date('2026-01-05T00:00:00.000Z'),
    number: 7, invoiceType: 'B', cae: 12345678901234, caeExpirationDate: '20260115', destinatary: 'Cliente',
    destinataryDocumentType: '99', destinataryDocument: '0', destinataryVatCondition: 5,
    items: [{ description: 'Servicio', units: 1, unitValue: 121, iva: '21' }], ...overrides,
})

let stored
let selected
const isOwn = ({ organization, _id }) => organization === 'org' && _id === 'cuit'
const setup = (invoiceDesign) => {
    sent = []
    selected = []
    stored = { ...data, invoiceDesign }
}
cuitModel.findOne = (where) => ({
    select: async (fields) => {
        selected.push(fields)
        const { invoiceDesign, ...cuit } = stored
        const result = fields === 'invoiceDesign' ? { invoiceDesign } : cuit
        return isOwn(where) ? { ...result, toJSON: () => result } : null
    },
})
cuitModel.updateOne = async (where, update) => {
    if (!isOwn(where)) return { matchedCount: 0 }
    Object.assign(stored, update)
    return { matchedCount: 1 }
}
invoiceModel.findOne = async () => ({ toJSON: () => invoice() })
invoiceModel.findOneAndUpdate = async () => ({})

const call = async (action, body, id = 'cuit') => {
    const res = { locals: { user: { organization: 'org' } } }
    res.status = (status) => { res.statusCode = status; return res }
    res.json = (content) => { res.body = content; return res }
    res.type = () => res
    res.send = res.json
    await action({ params: { id }, body }, res)
    return res
}
const save = (body, id) => call(CuitController.updateInvoiceDesign, body, id)

const textOf = (definition) => JSON.stringify(definition, (key, value) => (key === 'image' ? undefined : value))
const hasImage = (pdf) => pdf.toString('latin1').includes('/Subtype /Image')

test('saves the design trimmed and ignores everything else', async () => {
    setup()
    const { statusCode, body } = await save({
        logo: LOGO, tradeName: ' La Tienda ', email: 'hola@ejemplo.com', footerNote: 'Alias: LA.TIENDA\r\nGracias\n',
        delegationApprovedAt: new Date(), certificate: 'x', organization: 'other',
    })
    assert.equal(statusCode, 200)
    const expected = {
        logo: LOGO, tradeName: 'La Tienda', phone: '', email: 'hola@ejemplo.com', website: '', grossIncome: '', footerNote: 'Alias: LA.TIENDA\nGracias',
    }
    assert.deepEqual(body, expected)
    assert.deepEqual(stored, { ...data, invoiceDesign: expected })
    assert.deepEqual((await call(CuitController.getInvoiceDesign)).body, expected)
})

test('a CUIT without a design returns an empty one, and only the design is read', async () => {
    setup()
    const { statusCode, body } = await call(CuitController.getInvoiceDesign)
    assert.equal(statusCode, 200)
    assert.deepEqual(body, {})
    assert.deepEqual(selected, ['invoiceDesign'])
})

test('the design is not part of the other CUIT queries', () => {
    assert.equal(cuitModel.schema.path('invoiceDesign').options.select, false)
})

test('rejects logos that are not a small JPEG', async () => {
    for (const logo of [
        'C:/Windows/win.ini', '/etc/passwd', 'src/server.js', 'https://ejemplo.com/logo.jpg', 'data:image/png;base64,iVBORw0KGgo=',
        'data:image/svg+xml;base64,PHN2Zz4=', `${LOGO}\n/etc/passwd`, `data:image/jpeg;base64,${'A'.repeat(70000)}`,
        'data:image/jpeg;base64,AAAA', LOGO.slice(0, 60), ['x'], { a: 1 },
    ]) {
        setup()
        const { statusCode, body } = await save({ logo })
        assert.equal(statusCode, 400, JSON.stringify(logo).slice(0, 60))
        assert.match(body.message, /logo/)
        assert.equal(stored.invoiceDesign, undefined)
        assert.equal((await call(CuitController.previewInvoiceDesign, { logo })).statusCode, 400)
    }
})

test('rejects invalid texts', async () => {
    for (const body of [
        { tradeName: 'a'.repeat(61) }, { tradeName: { $gt: '' } }, { phone: 1155555555 }, { email: 'hola' }, { website: 'a'.repeat(101) },
        { grossIncome: ['1'] }, { footerNote: 'a'.repeat(301) }, { footerNote: '1\n2\n3\n4\n5' },
    ]) {
        setup()
        assert.equal((await save(body)).statusCode, 400, JSON.stringify(body))
        assert.equal(stored.invoiceDesign, undefined)
    }
})

test('does not read, change or preview the CUIT of another organization', async () => {
    setup({ tradeName: 'La Tienda' })
    for (const action of ['getInvoiceDesign', 'updateInvoiceDesign', 'previewInvoiceDesign']) {
        assert.equal((await call(CuitController[action], { tradeName: 'Otro' }, 'other')).statusCode, 404)
    }
    assert.equal(stored.invoiceDesign.tradeName, 'La Tienda')
})

test('the preview uses the unsaved design and does not save it', async () => {
    setup()
    const { body } = await call(CuitController.previewInvoiceDesign, { logo: LOGO })
    assert.equal(body.subarray(0, 5).toString(), '%PDF-')
    assert.equal(hasImage(body), true)
    assert.equal(stored.invoiceDesign, undefined)
})

test('the design reaches the downloaded and the emailed PDF', async () => {
    setup({ logo: LOGO })
    assert.equal(hasImage((await InvoiceDeliveryService.getPdf('org', 'cuit', 'invoice')).pdf), true)
    await InvoiceDeliveryService.sendByEmail('org', 'cuit', 'invoice', 'cliente@ejemplo.com')
    assert.equal(hasImage(sent[0].attachments[0].content), true)

    setup()
    assert.equal(hasImage((await InvoiceDeliveryService.getPdf('org', 'cuit', 'invoice')).pdf), false)
})

test('prints the design next to the legal name', () => {
    const invoiceDesign = {
        tradeName: 'La Tienda 🎁', phone: '11 5555-5555', email: 'hola@ejemplo.com', website: '@latienda', grossIncome: 'Exento',
        footerNote: 'Alias: LA.TIENDA\nGracias',
    }
    const text = textOf(getInvoiceDefinition(invoice(), { ...data, invoiceDesign }))
    for (const expected of ['Emisor S.A.', '"La Tienda"', '11 5555-5555', 'hola@ejemplo.com', '@latienda', '"Ingresos Brutos: ","bold":true},"Exento"',
        'Alias: LA.TIENDA\\nGracias']) {
        assert.ok(text.includes(expected), expected)
    }
})

test('a long word does not widen the header and push the fiscal data off the page', () => {
    const invoiceDesign = { website: 'w'.repeat(100) }
    const { table } = getInvoiceDefinition(invoice(), { ...data, invoiceDesign }).content[0].stack[1]
    assert.ok(table.widths.every(Number.isFinite), 'pdfmake widens the * columns to fit a word')
})

test('without a design, or with an empty one, there are no empty fields and gross income is the CUIT', () => {
    for (const invoiceDesign of [undefined, {}, { logo: '', tradeName: '', phone: '', email: '', website: '', grossIncome: '', footerNote: '' }]) {
        const text = textOf(getInvoiceDefinition(invoice(), { ...data, invoiceDesign }))
        assert.match(text, /"Ingresos Brutos: ","bold":true},"20-11111111-2"/)
        assert.doesNotMatch(text, /Teléfono|Correo|Web/)
    }
})

test('the note of the invoice is added below the one of the CUIT', () => {
    const invoiceDesign = { footerNote: 'Alias: LA.TIENDA' }
    const both = textOf(getInvoiceDefinition(invoice({ footerNote: 'Abono de enero 😀\nGracias' }), { ...data, invoiceDesign }))
    assert.ok(both.indexOf('Alias: LA.TIENDA') > 0)
    assert.ok(both.indexOf('Abono de enero\\nGracias') > both.indexOf('Alias: LA.TIENDA'))
    const plain = textOf(getInvoiceDefinition(invoice(), data))
    for (const footerNote of ['', null, undefined]) assert.equal(textOf(getInvoiceDefinition(invoice({ footerNote }), data)), plain)
})

test('every page has the Facturama line', async () => {
    assert.equal(getInvoiceDefinition(invoice(), data).footer.text, 'Factura hecha con Facturama.com.ar')
    assert.equal(getInvoiceDefinition(invoice({ invoiceType: 'NOTA_CREDITO_B' }), data).footer.text, 'Nota de crédito hecha con Facturama.com.ar')

    const items = Array.from({ length: 60 }, () => ({ description: 'Servicio', units: 1, unitValue: 10, iva: '21' }))
    const pdf = (await createInvoicePdf(invoice({ items }), data)).toString('latin1')
    const pages = pdf.match(/\/Type \/Page\b/g).length
    assert.ok(pages > 1)
    // pdfmake pone un enlace por palabra: "Factura hecha con Facturama.com.ar"
    assert.equal(pdf.match(/\/URI \(https:\/\/facturama\.com\.ar\)/g).length, pages * 4)
})
