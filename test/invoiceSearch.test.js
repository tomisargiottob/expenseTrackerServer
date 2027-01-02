import test from 'node:test'
import assert from 'node:assert/strict'
import invoiceModel from '../src/models/invoicer/Invoice'
import InvoiceController from '../src/controllers/invoicer/invoices'
import AFIPService from '../src/services/AFIPService'
import InvoiceService from '../src/services/invoiceService'

const INVOICES = [
    { cuit: 'c1', number: 1234, destinatary: 'Ana Pérez', destinataryDocument: '20111111112', status: 'PENDING', origin: 'MANUAL', invoiceType: 'A', date: new Date('2026-11-30') },
    { cuit: 'c1', number: 2, origin: 'mercadopago', destinatary: 'Kiosco (Centro)', status: 'PROCESSED', destinataryDocument: '30-22222222-3', invoiceType: 'NOTA_CREDITO_A', date: new Date('2026-12-01') },
    { cuit: 'c1', number: 3, destinatary: 'Acme S.A.', status: 'PENDING', destinataryDocument: '30123499995', invoiceType: 'A', date: new Date('2026-12-31T15:00:00Z') },
    { cuit: 'c2', number: 1234, destinatary: 'Ana Pérez', destinataryDocument: '20111111112', status: 'PENDING' },
]

// Colección en memoria, en lugar de Mongo. Como en Mongo, una condición vacía coincide con todo
const matches = (invoice, where) => Object.entries(where).every(([key, value]) => {
    if (key === '$or') return value.some((condition) => matches(invoice, condition))
    if (key === '$and') return value.every((condition) => matches(invoice, condition))
    if (key === 'date') return !(invoice.date < value.$gte) && !(invoice.date >= value.$lt)
    return value instanceof RegExp ? value.test(invoice[key]) : invoice[key] === value
})

let page
invoiceModel.count = async (where) => INVOICES.filter((invoice) => matches(invoice, where)).length
invoiceModel.find = (where) => {
    page = {}
    const query = {
        sort: () => query,
        skip: (skip) => { page.skip = skip; return query },
        limit: async (limit) => {
            page.limit = limit
            return INVOICES.filter((invoice) => matches(invoice, where)).map((invoice) => ({ toJSON: () => invoice }))
        },
    }
    return query
}

const search = async (filter, status, origin, rest) => {
    const { invoices, count } = await InvoiceService.all('c1', { filter, status, origin, ...rest })
    assert.equal(count, invoices.length)
    assert.ok(invoices.every(({ cuit }) => cuit === 'c1'))
    return invoices.map(({ number }) => number)
}

test('searching by name returns only the matching invoices', async () => {
    assert.deepEqual(await search('pérez'), [1234])
    assert.deepEqual(await search('nadie'), [])
})

test('searching by number matches the invoice number and the document', async () => {
    assert.deepEqual(await search('1234'), [1234, 3])
    assert.deepEqual(await search('00001234'), [1234])
})

test('searching by a document with dashes returns only that customer', async () => {
    assert.deepEqual(await search('30-2222'), [2])
})

test('special characters are searched literally', async () => {
    assert.deepEqual(await search('('), [2])
    assert.deepEqual(await search('S.A.'), [3])
    assert.deepEqual(await search('.*'), [])
    assert.deepEqual(await search('\\'), [])
})

test('an empty search returns every invoice of the CUIT', async () => {
    assert.deepEqual(await search(undefined), [1234, 2, 3])
    assert.deepEqual(await search('  '), [1234, 2, 3])
})

test('the status narrows the search', async () => {
    assert.deepEqual(await search(undefined, 'PENDING'), [1234, 3])
    assert.deepEqual(await search('acme', 'PENDING'), [3])
    assert.deepEqual(await search('acme', 'PROCESSED'), [])
    assert.deepEqual(await search(undefined, 'REJECTED'), [])
    assert.deepEqual(await search(undefined, ''), [1234, 2, 3])
})

test('the origin narrows the search', async () => {
    assert.deepEqual(await search(undefined, undefined, 'MANUAL'), [1234])
    assert.deepEqual(await search(undefined, 'PROCESSED', 'mercadopago'), [2])
    assert.deepEqual(await search('pérez', undefined, 'mercadopago'), [])
    // La 3 es anterior a este dato: aparece solo sin filtrar
    assert.deepEqual(await search(undefined, undefined, 'SPREADSHEET'), [])
    for (const origin of ['manual', 'SALES', { $ne: null }, ['MANUAL']]) {
        await assert.rejects(search(undefined, undefined, origin), /origen de factura válido/, JSON.stringify(origin))
    }
})

test('the type narrows the search', async () => {
    const searchType = (invoiceType, status) => search(undefined, status, undefined, { invoiceType })
    assert.deepEqual(await searchType('A'), [1234, 3])
    assert.deepEqual(await searchType('NOTA_CREDITO_A'), [2])
    assert.deepEqual(await searchType('A', 'PROCESSED'), [])
    assert.deepEqual(await searchType(''), [1234, 2, 3])
    for (const invoiceType of ['a', 'X', 'toString', { $ne: null }, ['A']]) {
        await assert.rejects(searchType(invoiceType), /tipo de factura válido/, JSON.stringify(invoiceType))
    }
})

test('the period includes its first and last day', async () => {
    const searchDates = (dateFrom, dateTo, filter) => search(filter, undefined, undefined, { dateFrom, dateTo })
    assert.deepEqual(await searchDates('2026-12-01', '2026-12-31'), [2, 3])
    assert.deepEqual(await searchDates('2026-12-02', '2026-12-30'), [])
    assert.deepEqual(await searchDates('2026-12-01'), [2, 3])
    assert.deepEqual(await searchDates(undefined, '2026-11-30'), [1234])
    assert.deepEqual(await searchDates('2026-12-01', '2026-12-31', 'acme'), [3])
    assert.deepEqual(await searchDates('', ''), [1234, 2, 3])
})

test('rejects a date that does not exist', async () => {
    for (const date of ['2026-02-31', '2026-13-01', '01/12/2026', '2026-12-01T00:00:00Z', 'hoy', { $ne: null }, ['2026-12-01']]) {
        await assert.rejects(search(undefined, undefined, undefined, { dateFrom: date }), /período válido/, JSON.stringify(date))
        await assert.rejects(search(undefined, undefined, undefined, { dateTo: date }), /período válido/, JSON.stringify(date))
    }
})

test('rejects a status that does not exist', async () => {
    for (const status of ['pending', 'OTHER', { $ne: null }, ['PENDING']]) {
        await assert.rejects(search(undefined, status), /estado de factura válido/, JSON.stringify(status))
    }
})

test('verifying an invoice returns what AFIP answered', async () => {
    const { verifyInvoice } = AFIPService.prototype
    AFIPService.prototype.verifyInvoice = async () => 'PROCESSED'
    invoiceModel.findOne = async (where) => {
        assert.deepEqual(where, { _id: 'i1', cuit: 'c1' })
        return { toJSON: () => ({ status: 'PROCESSED', cae: 123, caeExpirationDate: '20270101', destinatary: 'Ana' }) }
    }
    const res = { locals: { user: { organization: 'org' } }, status(code) { this.statusCode = code; return this }, json(body) { this.body = body } }
    try {
        await InvoiceController.verifyInvoice({ params: { id: 'c1', invoiceId: 'i1' } }, res)
    } finally {
        AFIPService.prototype.verifyInvoice = verifyInvoice
    }
    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.body, { status: 'PROCESSED', cae: 123, caeExpirationDate: '20270101', reason: undefined })
})

test('the page size is always limited', async () => {
    const getPage = async (skip, limit) => {
        await InvoiceService.all('c1', { skip, limit })
        return page
    }
    assert.deepEqual(await getPage(), { skip: 0, limit: 10 })
    assert.deepEqual(await getPage('20', '50'), { skip: 20, limit: 50 })
    assert.deepEqual(await getPage('0', '0'), { skip: 0, limit: 10 })
    assert.deepEqual(await getPage('-5', '-5'), { skip: 0, limit: 1 })
    assert.deepEqual(await getPage('x', '100000'), { skip: 0, limit: 100 })
})

test('invoices are indexed by CUIT and creation date', () => {
    const indexes = invoiceModel.schema.indexes().map(([fields]) => fields)
    assert.ok(indexes.some((fields) => JSON.stringify(fields) === JSON.stringify({ cuit: 1, createdAt: -1 })))
})
