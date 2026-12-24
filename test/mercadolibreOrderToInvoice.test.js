import test from 'node:test'
import assert from 'node:assert/strict'
import { getSaleId, isMarketplaceOrder, isPaid, isReturned, orderToInvoice } from '../src/services/mercadolibre/orderToInvoice'

const monotributo = { registerType: 'MONOTRIBUTO', vat: 21 }
const inscripto = { registerType: 'RESPONSABLE_INSCRIPTO', vat: 21 }

const order = (overrides) => ({
    id: 1, pack_id: null, status: 'paid', currency_id: 'ARS', total_amount: 1000,
    order_items: [{ item: { title: 'Remera' }, quantity: 2, unit_price: 500, sale_fee: 70 }],
    payments: [{ status: 'approved', transaction_amount: 1000, transaction_amount_refunded: 0 }],
    ...overrides,
})
const person = (type = 'DNI', number = '30111222') => ({
    name: 'Ana', last_name: 'Pérez', identification: { type, number }, taxes: { taxpayer_type: { description: 'Consumidor Final' } },
})
const company = (description) => ({
    name: 'Empresa SA', identification: { type: 'CUIT', number: '30111111118' }, taxes: { taxpayer_type: { description } },
})
const build = ({ orders = [order()], billingInfo = person(), shippingCost = 0, hasFiscalDocument = false, cuit = inscripto } = {}) =>
    orderToInvoice({ orders, billingInfo, shippingCost, hasFiscalDocument }, cuit)

test('the VAT condition of the buyer sets the type of invoice', () => {
    for (const [billingInfo, type, condition] of [
        [person(), 'B', 5],
        [company('IVA Responsable Inscripto'), 'A', 1],
        [company('Monotributo'), 'A', 6],
        [company('IVA Exento'), 'B', 4],
    ]) {
        const { invoiceData, missing } = build({ billingInfo })
        assert.deepEqual(missing, [])
        assert.equal(invoiceData.invoiceType, type)
        assert.equal(invoiceData.destinataryVatCondition, condition)
        const fromMonotributo = build({ billingInfo, cuit: monotributo })
        assert.deepEqual(fromMonotributo.missing, [])
        assert.equal(fromMonotributo.invoiceData.invoiceType, 'C')
    }
})

test('invoices what the buyer paid, without the Mercado Libre fees', () => {
    const { invoiceData } = build()
    assert.equal(invoiceData.destinatary, 'Ana Pérez')
    assert.deepEqual(invoiceData.items, [{ description: 'Remera', units: 2, unitValue: 500, iva: 21 }])
})

test('shipping is an item only when the buyer paid for it', () => {
    assert.deepEqual(build({ shippingCost: 350.5 }).invoiceData.items[1], { description: 'Envío', units: 1, unitValue: 350.5, iva: 21 })
    assert.equal(build().invoiceData.items.length, 1)
    assert.match(orderToInvoice({ orders: [order()], billingInfo: person(), hasFiscalDocument: false }, inscripto).missing[0], /envío/)
})

test('a cart gives one invoice, without the cancelled orders', () => {
    const orders = [
        order({ pack_id: 9 }),
        order({ id: 2, pack_id: 9, total_amount: 300, order_items: [{ item: { title: 'Gorra' }, quantity: 1, unit_price: 300 }] }),
        order({ id: 3, pack_id: 9, status: 'cancelled' }),
    ]
    const { invoiceData, missing } = build({ orders })
    assert.deepEqual(missing, [])
    assert.deepEqual(invoiceData.items.map(({ description }) => description), ['Remera', 'Gorra'])
    assert.deepEqual(orders.map(getSaleId), ['9', '9', '9'])
    assert.equal(getSaleId(order()), '1')
})

test('identifies a final consumer with a CUIL by the DNI inside it', () => {
    const { invoiceData } = build({ billingInfo: person('CUIL', '27-05111222-3') })
    assert.equal(invoiceData.destinataryDocumentType, '96')
    assert.equal(invoiceData.destinataryDocument, '5111222')
    assert.equal(build({ billingInfo: company('Monotributo') }).invoiceData.destinataryDocument, '30111111118')
})

test('says what is missing and never guesses the VAT condition', () => {
    const missing = (params) => build(params).missing
    const amount = (overrides) => missing({ orders: [order(overrides)] })
    assert.deepEqual(missing({ billingInfo: company('Otra cosa') }), ['Falta la condición frente al IVA del comprador'])
    assert.deepEqual(missing({ billingInfo: company(undefined) }), ['Falta la condición frente al IVA del comprador'])
    assert.deepEqual(missing({ billingInfo: { name: 'Ana', identification: { type: 'DNI', number: '30111222' } } }), [])
    assert.deepEqual(missing({ billingInfo: null }), ['Falta el nombre del comprador', 'Falta un DNI o CUIT válido del comprador'])
    assert.match(missing({ hasFiscalDocument: true })[0], /ya tiene una factura en Mercado Libre/)
    assert.match(amount({ currency_id: 'USD' })[0], /pesos argentinos/)
    assert.match(amount({ total_amount: 900 })[0], /no coinciden/)
    assert.match(amount({ status: 'partially_refunded' })[0], /devolución parcial/)
    assert.match(amount({ payments: [{ status: 'approved', transaction_amount_refunded: 10 }] })[0], /devolución parcial/)
    assert.match(amount({ coupon: { amount: 100 } })[0], /cupón/)
    assert.match(amount({ payments: [{ status: 'approved', coupon_amount: 50 }] })[0], /cupón/)
    assert.match(amount({ context: { flows: ['cbt'] } })[0], /venta especial/)
    // No poder comprobarlo no es lo mismo que saber que no tiene
    assert.match(orderToInvoice({ orders: [order()], billingInfo: person(), shippingCost: 0 }, inscripto).missing[0], /No pudimos comprobar/)
})

test('only paid sales can be invoiced', () => {
    assert.equal(isPaid([order()]), true)
    assert.equal(isPaid([order(), order({ status: 'cancelled' })]), true)
    // Un pago rechazado antes del aprobado no cambia nada
    assert.equal(isPaid([order({ payments: [{ status: 'rejected' }, { status: 'approved' }] })]), true)
    for (const orders of [
        [order({ status: 'cancelled' })],
        [order({ status: 'payment_in_process' })],
        [order(), order({ status: 'payment_required' })],
        [order({ payments: [{ status: 'refunded' }] })],
        [order({ payments: [{ status: 'in_mediation' }] })],
        [order({ payments: [{ status: 'charged_back' }] })],
    ]) assert.equal(isPaid(orders), false)
    assert.equal(isReturned([order()]), false)
    assert.equal(isReturned([order({ status: 'cancelled' })]), true)
})

test('leaves out the sales of Mercado Pago', () => {
    const inChannel = (channel) => isMarketplaceOrder(order({ context: { channel } }))
    assert.equal(inChannel('marketplace'), true)
    assert.equal(isMarketplaceOrder(order()), true)
    assert.equal(inChannel('proximity'), false)
    assert.equal(inChannel('mp-channel'), false)
})
