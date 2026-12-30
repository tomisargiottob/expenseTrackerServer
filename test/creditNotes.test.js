import test from 'node:test'
import assert from 'node:assert/strict'
import AFIPService from '../src/services/AFIPService'
import BalanceService from '../src/services/balanceService'
import CreditNoteService from '../src/services/creditNoteService'
import MonotributoAlertService from '../src/services/monotributoAlertService'
import cuitModel from '../src/models/invoicer/Cuit'
import invoiceModel from '../src/models/invoicer/Invoice'

const cuit = { _id: 'c1', cuit: '20-11111111-2', salePoint: '00002', vat: 21 }
let stored

// Colección en memoria, con los filtros que usa el servicio
const matches = (value, condition) => (condition?.$in ? condition.$in.includes(value) : value === condition)
invoiceModel.find = async (where) => stored.filter((invoice) =>
    Object.entries(where).every(([key, condition]) => matches(invoice[key], condition)))
invoiceModel.create = async (data) => { stored.push({ ...data, _id: 'new', asociatedInvoice: Number(data.asociatedInvoice) }); return stored.at(-1) }
invoiceModel.updateOne = async (_, data) => { Object.assign(stored.at(-1), data) }
cuitModel.findOne = async () => cuit
BalanceService.create = async () => {}
MonotributoAlertService.check = async () => {}

const items = (unitValue) => [{ description: 'Servicio', units: 1, unitValue, iva: '21' }]
const invoice = (overrides) => ({ _id: 'i', cuit: 'c1', number: 12, invoiceType: 'B', status: 'PROCESSED', version: 'v2', items: items(121), ...overrides })
const note = (overrides) => invoice({ _id: 'n', number: 3, invoiceType: 'NOTA_CREDITO_B', asociatedInvoice: 12, asociatedSalePoint: '00002', ...overrides })

const getCredits = async (invoices, notes) => {
    stored = [...invoices, ...notes]
    return (await CreditNoteService.withCredits(cuit, invoices)).map(({ creditedAmount, annulled }) => [creditedAmount, annulled])
}

const issue = async (documents, overrides) => {
    stored = documents
    const service = new AFIPService()
    service.getCuitToken = async () => ({ token: 'token', sign: 'sign' })
    service.soapClient = {
        FECAESolicitarAsync: async () => [{ FECAESolicitarResult: { FeCabResp: { Resultado: 'A' }, FeDetResp: { FECAEDetResponse: [{ CAE: '1' }] } } }],
    }
    await service.createAFIPInvoice('c1', 'org', {
        number: '4', date: '2026-12-30T00:00:00.000Z', invoiceType: 'NOTA_CREDITO_B', destinatary: 'Cliente', destinataryDocumentType: '96',
        destinataryDocument: '30111222', destinataryVatCondition: 5, items: items(121), status: 'PENDING', version: 'v2',
        asociatedInvoice: 12, asociatedSalePoint: '00002', ...overrides,
    })
}

test('an invoice is annulled when its credit notes add up to its total', async () => {
    assert.deepEqual(await getCredits([invoice()], []), [[undefined, undefined]])
    assert.deepEqual(await getCredits([invoice()], [note()]), [[121, true]])
    assert.deepEqual(await getCredits([invoice()], [note({ items: items(21) })]), [[21, false]])
    assert.deepEqual(await getCredits([invoice()], [note({ items: items(21) }), note({ items: items(100) })]), [[121, true]])
})

test('only the issued notes of that same invoice count', async () => {
    for (const overrides of [
        { status: 'REJECTED' }, { status: 'PENDING' }, { invoiceType: 'NOTA_CREDITO_A' }, { asociatedInvoice: 13 },
        { asociatedSalePoint: '00001' }, { cuit: 'c2' },
    ]) {
        assert.deepEqual(await getCredits([invoice()], [note(overrides)]), [[undefined, undefined]], JSON.stringify(overrides))
    }
})

test('finds the invoice when the sale point of the CUIT changed', async () => {
    const old = invoice({ issuer: { salePoint: '1' } })
    assert.deepEqual(await getCredits([old, invoice()], [note({ asociatedSalePoint: '00001' })]), [[121, true], [undefined, undefined]])
    // Las notas viejas no guardaban el punto de venta de la factura: es el de la nota
    assert.deepEqual(await getCredits([old], [note({ asociatedSalePoint: undefined, issuer: { salePoint: '00001' } })]), [[121, true]])
})

test('does not look for notes when no invoice can have them', async () => {
    const documents = [invoice({ status: 'REJECTED' }), invoice({ version: 'v1', items: [] }), note()]
    const { find } = invoiceModel
    invoiceModel.find = () => assert.fail('no debería consultar')
    try {
        assert.deepEqual(await CreditNoteService.withCredits(cuit, documents), documents)
    } finally {
        invoiceModel.find = find
    }
})

test('an invoice cannot be annulled twice', async () => {
    const documents = [invoice()]
    await issue(documents)
    assert.equal(documents.at(-1).status, 'PROCESSED')
    await assert.rejects(issue(documents), /ya está anulada/)
    assert.equal(documents.length, 2)
})

test('a rejected note can be issued again, and a pending one has to be verified first', async () => {
    await issue([invoice(), note({ status: 'REJECTED' })])
    assert.equal(stored.length, 3)
    await assert.rejects(issue([invoice(), note({ status: 'PENDING' })]), /pendiente/)
    assert.equal(stored.length, 2)
})

test('the notes of an invoice cannot add up to more than its total', async () => {
    const partial = () => [invoice(), note({ items: items(21) })]
    await assert.rejects(issue(partial()), /\$ 100,00/)
    await issue(partial(), { items: items(100) })
    assert.equal(stored.length, 3)
})

test('an invoice that is not in Facturama does not block its note', async () => {
    await issue([])
    await issue([invoice({ version: 'v1', items: [] })])
    assert.equal(stored.length, 2)
})
