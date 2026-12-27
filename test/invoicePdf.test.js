import test from 'node:test'
import assert from 'node:assert/strict'
import { ALL_COPIES, createInvoicePdf, getInvoiceDefinition } from '../src/services/invoicePdf'

const cuit = {
    fullname: 'Emisor S.A.', cuit: '20-11111111-2', address: 'Calle 1', salePoint: '2', vat: 21,
    registerType: 'RESPONSABLE_INSCRIPTO', initAct: new Date('2020-03-01T00:00:00.000Z'),
}
const invoice = (overrides) => ({
    date: new Date('2026-01-05T00:00:00.000Z'), number: 7, invoiceType: 'B', cae: 12345678901234, caeExpirationDate: '20260115',
    destinatary: 'Cliente', destinataryDocumentType: '80', destinataryDocument: '30111111118', destinataryVatCondition: 4,
    items: [{ description: 'Servicio', units: 2, unitValue: 121, iva: '21' }],
    ...overrides,
})

// Todo el texto del documento, en orden
const getText = (node) => {
    if (Array.isArray(node)) return node.map(getText).join(' ')
    if (node === null || typeof node !== 'object') return String(node ?? '')
    return ['text', 'stack', 'columns', 'content'].map((key) => (key in node ? getText(node[key]) : '')).join('')
        + (node.table ? getText(node.table.body) : '')
}
const textOf = (data, copies) => getText(getInvoiceDefinition(data, cuit, copies)).replace(/\s+/g, ' ')

const findQr = (node) => {
    if (!node || typeof node !== 'object') return undefined
    if (node.qr) return node.qr
    return Object.values(node).map(findQr).find(Boolean)
}
const getQrData = (data) => {
    const [url, payload] = findQr(getInvoiceDefinition(data, cuit)).split('?p=')
    assert.equal(url, 'https://www.arca.gob.ar/fe/qr/')
    return JSON.parse(Buffer.from(payload, 'base64').toString())
}

test('shows the number, the CAE and the recipient', () => {
    const text = textOf(invoice())
    for (const expected of ['FACTURA', 'COD. 06', '00002-00000007', 'CAE N°: 12345678901234', 'Fecha de vto. de CAE: 15/01/2026',
        'CUIT: 30111111118', 'Condición frente al IVA: Exento', 'Servicio', 'Importe total: $ 242,00']) {
        assert.ok(text.includes(expected), `${expected} in: ${text}`)
    }
})

test('B informs the VAT it contains, A itemizes it and C shows none', () => {
    assert.match(textOf(invoice()), /Ley 27\.743\) IVA Contenido: \$ 42,00/)

    const items = [
        { description: 'Uno', units: 1, unitValue: 121, iva: '21' },
        { description: 'Dos', units: 1, unitValue: 110.5, iva: '10.5' },
        { description: 'Tres', units: 1, unitValue: 50, iva: 'Exento' },
        { description: 'Cuatro', units: 1, unitValue: 30, iva: 'No gravado' },
    ]
    const invoiceA = textOf(invoice({ invoiceType: 'A', destinataryVatCondition: 1, items }))
    for (const expected of ['Importe exento: $ 50,00', 'Importe no gravado: $ 30,00', 'Importe neto gravado: $ 200,00',
        'IVA 21%: $ 21,00', 'IVA 10,5%: $ 10,50', 'Importe total: $ 311,50']) {
        assert.ok(invoiceA.includes(expected), `${expected} in: ${invoiceA}`)
    }
    assert.doesNotMatch(invoiceA, /IVA Contenido/)

    assert.doesNotMatch(textOf(invoice({ invoiceType: 'C' })), /IVA Contenido|IVA 21/)
})

test('a credit note shows the invoice it credits', () => {
    const text = textOf(invoice({ invoiceType: 'NOTA_CREDITO_B', asociatedInvoice: 3 }))
    assert.match(text, /NOTA DE CRÉDITO/)
    assert.match(text, /COD\. 08/)
    assert.match(text, /Comprobante asociado: Factura B 00002-00000003/)
    const previous = textOf(invoice({ invoiceType: 'NOTA_CREDITO_B', asociatedInvoice: 3, asociatedSalePoint: '00001' }))
    assert.match(previous, /Comprobante N°: 00002-00000007/)
    assert.match(previous, /Comprobante asociado: Factura B 00001-00000003/)
})

test('the QR has the data ARCA requires', () => {
    assert.deepEqual(getQrData(invoice()), {
        ver: 1, fecha: '2026-01-05', cuit: 20111111112, ptoVta: 2, tipoCmp: 6, nroCmp: 7, importe: 242, moneda: 'PES', ctz: 1,
        tipoDocRec: 80, nroDocRec: 30111111118, tipoCodAut: 'E', codAut: 12345678901234,
    })
})

test('an unidentified final consumer has no document', () => {
    const data = invoice({ destinataryDocumentType: '99', destinataryDocument: '0', destinataryVatCondition: 5 })
    assert.match(textOf(data), /Documento: Sin identificar/)
    assert.equal('nroDocRec' in getQrData(data), false)
})

test('generates a PDF with the requested copies, also with many items', async () => {
    const countPages = (pdf) => pdf.toString('latin1').match(/\/Type \/Page\b/g).length
    const original = await createInvoicePdf(invoice(), cuit)
    assert.equal(original.subarray(0, 5).toString(), '%PDF-')
    assert.equal(countPages(original), 1)
    assert.equal(countPages(await createInvoicePdf(invoice(), cuit, ALL_COPIES)), 3)

    const items = Array.from({ length: 40 }, (_, index) => ({ description: `Ítem ${index} 🎁`, units: 1, unitValue: 10, iva: '21' }))
    assert.equal(countPages(await createInvoicePdf(invoice({ items }), cuit)), 2)
})

test('drops the characters the font cannot draw', () => {
    const text = textOf(invoice({ destinatary: 'Ñandú 🎁 & Cía', items: [{ description: '“Café”\n🔥', units: 1, unitValue: 10, iva: '21' }] }))
    assert.match(text, /Razón social: Ñandú & Cía Domicilio/)
    assert.match(text, /“Café” 1 unidades/)
})

// El resultado no puede depender de la zona horaria del servidor
for (const timezone of ['UTC', 'America/Argentina/Buenos_Aires']) {
    test(`invoice dates with server in ${timezone}`, () => {
        process.env.TZ = timezone
        assert.equal(new Date('2026-01-05T00:00:00.000Z').getDate(), timezone === 'UTC' ? 5 : 4)

        for (const date of ['2026-01-05T00:00:00.000Z', '2026-01-05T18:00:00.000Z']) {
            const text = textOf(invoice({ date: new Date(date) }))
            assert.match(text, /Fecha de emisión: 05\/01\/2026/)
            assert.match(text, /Inicio de actividades: 01\/03\/2020/)
            assert.match(text, /desde: 05\/01\/2026 Hasta: 05\/01\/2026/)
        }
        assert.match(textOf(invoice({
            startDate: new Date('2028-02-01T00:00:00.000Z'), endDate: new Date('2028-02-29T00:00:00.000Z'),
        })), /desde: 01\/02\/2028 Hasta: 29\/02\/2028/)
    })
}
