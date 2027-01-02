import test from 'node:test'
import assert from 'node:assert/strict'

const { default: AFIPService } = await import('../src/services/AFIPService')
const { default: cuitModel } = await import('../src/models/invoicer/Cuit')
const { default: customerModel } = await import('../src/models/invoicer/Customer')
const { default: productModel } = await import('../src/models/invoicer/Product')
const { default: invoiceBatchModel } = await import('../src/models/invoicer/InvoiceBatch')
const { default: recurringInvoiceModel } = await import('../src/models/invoicer/RecurringInvoice')
const { default: InvoiceController } = await import('../src/controllers/invoicer/invoices')
const { default: InvoiceDeliveryService } = await import('../src/services/invoiceDeliveryService')
const { CustomerController, ProductController } = await import('../src/controllers/invoicer/catalog')

const customer = { name: 'Ana', documentType: '96', document: '12345678', vatCondition: 5, email: 'ana@ejemplo.com' }
const product = { name: 'Remera', unitValue: 24500.5, iva: '21' }

// Cada CUIT es de una organización
const owners = { c1: 'org', c2: 'org', c3: 'org-other' }
cuitModel.findOne = ({ organization, _id }) => ({
    select: async () => (owners[_id] === organization ? { _id, toJSON: () => ({}) } : null),
})

let hasRecurring
recurringInvoiceModel.exists = async ({ cuit, customer: id }) => (hasRecurring && cuit === 'c1' && id === 'i1' ? {} : null)

let calls
let duplicated
const duplicateError = () => Object.assign(new Error('E11000'), { code: 11000 })
for (const [type, model] of [['customers', customerModel], ['products', productModel]]) {
    // Un solo elemento guardado, "i1", en el CUIT c1
    const exists = ({ _id, cuit }) => _id === 'i1' && cuit === 'c1'
    model.create = async (data) => {
        calls.push([type, 'create', data])
        if (duplicated) throw duplicateError()
        return { toJSON: () => ({ _id: 'new', __v: 0, ...data }) }
    }
    model.findOneAndUpdate = async (filter, { $set }) => {
        calls.push([type, 'update', filter, $set])
        if (duplicated) throw duplicateError()
        return exists(filter) ? { toJSON: () => ({ _id: 'i1', __v: 0, cuit: 'c1', ...$set }) } : null
    }
    model.deleteOne = async (filter) => {
        calls.push([type, 'delete', filter])
        return { deletedCount: exists(filter) ? 1 : 0 }
    }
    model.bulkWrite = async (operations) => {
        calls.push([type, 'bulk', operations.map(({ updateOne }) => updateOne)])
        if (duplicated) throw duplicateError()
    }
}

const run = async (handler, { id = 'c1', itemId = 'i1', organization = 'org', body } = {}) => {
    const res = {
        locals: { user: { organization } },
        status(code) { this.statusCode = code; return this },
        json(data) { this.body = data; return this },
        end() { return this },
    }
    await handler({ params: { id, itemId }, body }, res)
    return res
}

test.beforeEach(() => {
    calls = []
    duplicated = false
    hasRecurring = false
})

test('a customer with recurring invoices cannot be removed', async () => {
    hasRecurring = true
    const rejected = await run(CustomerController.remove)
    assert.equal(rejected.statusCode, 400)
    assert.match(rejected.body.message, /tiene facturas recurrentes/)
    assert.equal(calls.length, 0)
    assert.equal((await run(ProductController.remove)).statusCode, 204)
})

for (const [name, controller, valid] of [['customer', CustomerController, customer], ['product', ProductController, product]]) {
    test(`creates and updates a ${name} with the known fields only`, async () => {
        const body = { ...valid, name: ` ${valid.name} `, cuit: 'c3', _id: 'x' }
        const created = await run(controller.create, { body })
        assert.equal(created.statusCode, 200)
        assert.deepEqual(created.body, { ...valid, id: 'new' })
        assert.deepEqual(calls[0][2], { ...valid, cuit: 'c1' })

        const updated = await run(controller.update, { body })
        assert.deepEqual(updated.body, { ...valid, id: 'i1' })
        assert.deepEqual(calls[1].slice(2), [{ _id: 'i1', cuit: 'c1' }, valid])
    })

    test(`does not touch a ${name} of another CUIT`, async () => {
        for (const handler of [controller.update, controller.remove]) {
            assert.equal((await run(handler, { id: 'c2', body: valid })).statusCode, 404)
        }
        calls = []
        for (const handler of [controller.getAll, controller.create, controller.update, controller.remove]) {
            assert.equal((await run(handler, { id: 'c3', body: valid })).statusCode, 404)
        }
        assert.equal(calls.length, 0)
    })

    test(`deletes a ${name}`, async () => {
        assert.equal((await run(controller.remove)).statusCode, 204)
        assert.deepEqual(calls[0][2], { _id: 'i1', cuit: 'c1' })
    })

    test(`explains that the ${name} already exists`, async () => {
        duplicated = true
        for (const handler of [controller.create, controller.update]) {
            const res = await run(handler, { body: valid })
            assert.equal(res.statusCode, 400)
            assert.match(res.body.message, /^Ya tenés un/)
        }
    })
}

test('rejects invalid data without saving', async () => {
    const invalid = [
        [CustomerController, customer, [
            { name: ' ' }, { name: { $ne: null } }, { documentType: '99', document: '0' }, { documentType: 'toString' }, { documentType: 96 },
            { document: '123' }, { document: '20123456789' }, { documentType: '80' }, { document: { $ne: null } },
            { vatCondition: 2 }, { vatCondition: undefined }, { vatCondition: '5' }, { email: 'ana' },
        ]],
        [ProductController, product, [
            { name: '' }, { unitValue: 0 }, { unitValue: -1 }, { unitValue: '10' }, { unitValue: Infinity }, { unitValue: undefined },
            { iva: '20' }, { iva: 21 }, { iva: undefined },
        ]],
    ]
    for (const [controller, valid, changes] of invalid) {
        for (const change of changes) {
            for (const handler of [controller.create, controller.update]) {
                const res = await run(handler, { body: { ...valid, ...change } })
                assert.equal(res.statusCode, 400, JSON.stringify(change))
                assert.ok(res.body.message)
            }
        }
    }
    assert.equal(calls.length, 0)
})

test('only a final consumer can have no document', async () => {
    for (const change of [{ document: '' }, { document: ' ' }, { document: undefined, documentType: undefined }, { document: '', documentType: '99' }]) {
        for (const handler of [CustomerController.create, CustomerController.update]) {
            const res = await run(handler, { body: { ...customer, ...change } })
            assert.equal(res.statusCode, 200, JSON.stringify(change))
            assert.deepEqual([res.body.documentType, res.body.document], ['99', ''])
        }
    }
    calls = []
    for (const documentType of ['96', '80', '99', undefined]) {
        const res = await run(CustomerController.create, { body: { ...customer, documentType, document: '', vatCondition: 1 } })
        assert.equal(res.statusCode, 400, documentType)
    }
    assert.equal(calls.length, 0)
})

test('accepts a CUIT with dashes, a customer without email and the VAT names', async () => {
    const res = await run(CustomerController.create, {
        body: { ...customer, documentType: '80', document: '30-12345678-9', vatCondition: 1, email: undefined },
    })
    assert.deepEqual([res.body.document, res.body.email], ['30123456789', ''])
    for (const iva of ['0', '10.5', 'Exento', 'No gravado']) {
        assert.equal((await run(ProductController.create, { body: { ...product, iva } })).statusCode, 200, iva)
    }
})

// Emisión de facturas
invoiceBatchModel.exists = async () => null
const invoiceData = {
    destinatary: 'Ana', destinataryDocumentType: '96', destinataryDocument: '12.345.678', destinataryVatCondition: 5,
    items: [
        { description: 'Remera', units: '2', unitValue: '24500.5', iva: 21 },
        { description: 'Envío', units: 1, unitValue: 0, iva: '21' },
    ],
}
const issue = async (body, afip = async () => [{ _id: 'invoice' }]) => {
    AFIPService.prototype.createAFIPInvoice = afip
    return run(InvoiceController.createInvoice, { body })
}

test('saves the customer and the products of an issued invoice, without changing the existing ones', async () => {
    assert.equal((await issue({ invoiceData, saveToCatalog: true })).statusCode, 200)
    const [[, , [savedCustomer]], [, , products]] = calls
    assert.deepEqual(savedCustomer, {
        filter: { cuit: 'c1', document: '12345678' },
        update: { $setOnInsert: { name: 'Ana', documentType: '96', vatCondition: 5, email: '' } },
        upsert: true,
    })
    // El envío no tiene precio: no se puede guardar, pero no impide guardar el resto
    assert.equal(products.length, 1)
    assert.deepEqual(products[0].filter, { cuit: 'c1', name: 'Remera' })
    assert.deepEqual(products[0].update, { $setOnInsert: { unitValue: 24500.5, iva: '21' } })
})

test('completes the chosen customer before saving the one of the invoice', async () => {
    const customerId = '64b000000000000000000001'
    customerModel.updateOne = async (filter, { $set }) => {
        calls.push(['customers', 'complete', filter, $set])
        if (duplicated && $set.document) throw duplicateError()
    }
    const isMissing = { $in: ['', null] }
    const documentChange = [{ _id: customerId, cuit: 'c1', document: '' }, { document: '12345678', documentType: '96', vatCondition: 5 }]
    const withMail = { ...invoiceData, mailTo: 'ana@ejemplo.com' }
    const { sendByEmail } = InvoiceDeliveryService
    InvoiceDeliveryService.sendByEmail = async () => {}
    try {
        for (const isDuplicated of [false, true]) {
            calls = []
            duplicated = isDuplicated
            await issue({ invoiceData: withMail, saveToCatalog: true, customerId })
            assert.deepEqual(calls.map(([, action]) => action), ['complete', 'complete', 'bulk', 'bulk'])
            assert.deepEqual(calls[0].slice(2), documentChange)
            assert.deepEqual(calls[1].slice(2), [{ _id: customerId, cuit: 'c1', document: '12345678', email: isMissing }, { email: 'ana@ejemplo.com' }])
        }
        duplicated = false
        calls = []
        // Sigue sin documento: solo se completa el correo
        await issue({ invoiceData: { ...withMail, destinataryDocumentType: '99', destinataryDocument: '0' }, saveToCatalog: true, customerId })
        assert.deepEqual(calls[0].slice(2), [{ _id: customerId, cuit: 'c1', document: '', email: isMissing }, { email: 'ana@ejemplo.com' }])
        assert.deepEqual(calls.map(([type, action]) => [type, action]), [['customers', 'complete'], ['products', 'bulk']])

        calls = []
        await issue({ invoiceData: withMail, customerId })
        assert.equal(calls.length, 0)
        for (const invalidId of [{ $ne: null }, 'x', undefined]) await issue({ invoiceData: withMail, saveToCatalog: true, customerId: invalidId })
        assert.ok(calls.every(([, action]) => action === 'bulk'))
    } finally {
        InvoiceDeliveryService.sendByEmail = sendByEmail
        delete customerModel.updateOne
    }
})

test('does not save an unidentified final consumer', async () => {
    await issue({ invoiceData: { ...invoiceData, destinataryDocumentType: '99', destinataryDocument: '0' }, saveToCatalog: true })
    assert.deepEqual(calls.map(([type]) => type), ['products'])
})

test('saves nothing if it was not requested or AFIP rejected the invoice', async () => {
    await issue({ invoiceData })
    await issue({ invoiceData, saveToCatalog: 'false' })
    const res = await issue({ invoiceData, saveToCatalog: true }, async () => { throw new Error('Rechazada') })
    assert.equal(res.statusCode, 400)
    assert.equal(calls.length, 0)
})

test('an issued invoice does not answer an error if the catalog fails', async (t) => {
    t.mock?.method(console, 'error', () => {})
    const { bulkWrite } = customerModel
    customerModel.bulkWrite = async () => { throw new Error('sin conexión') }
    try {
        assert.equal((await issue({ invoiceData, saveToCatalog: true })).statusCode, 200)
    } finally {
        customerModel.bulkWrite = bulkWrite
    }
    // Lo agregó otra factura al mismo tiempo: se siguen guardando los productos
    duplicated = true
    calls = []
    assert.equal((await issue({ invoiceData, saveToCatalog: true })).statusCode, 200)
    assert.deepEqual(calls.map(([type]) => type), ['customers', 'products'])
})
