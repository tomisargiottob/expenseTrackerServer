import test from 'node:test'
import assert from 'node:assert/strict'
import { isPaid, orderToInvoice } from '../src/services/tiendanube/orderToInvoice'

const monotributo = { registerType: 'MONOTRIBUTO', vat: 21 }
const inscripto = { registerType: 'RESPONSABLE_INSCRIPTO', vat: 21 }

const order = (overrides) => ({
    id: 1,
    status: 'open',
    payment_status: 'paid',
    currency: 'ARS',
    subtotal: '1000.00',
    discount: '0.00',
    total: '1000.00',
    contact_name: 'Ana Pérez',
    contact_identification: '30.111.222',
    billing_name: 'Ana Pérez',
    billing_customer_type: null,
    billing_business_name: null,
    billing_document_type: null,
    products: [{ name: 'Remera', quantity: '2', price: '500.00' }],
    ...overrides,
})
const company = {
    billing_customer_type: 'company',
    billing_business_name: 'Empresa SA',
    billing_document_type: 'cuit',
    contact_identification: '30-11111111-8',
}
const sum = ({ items }) => Math.round(items.reduce((total, { units, unitValue }) => total + units * unitValue, 0) * 100) / 100

test('a DNI buyer needs nothing else', () => {
    for (const [cuit, invoiceType] of [[monotributo, 'C'], [inscripto, 'B']]) {
        const { invoiceData, missing } = orderToInvoice(order(), cuit)
        assert.deepEqual(missing, [])
        assert.equal(invoiceData.invoiceType, invoiceType)
        assert.equal(invoiceData.destinataryDocumentType, '96')
        assert.equal(invoiceData.destinataryDocument, '30111222')
        assert.equal(invoiceData.destinataryVatCondition, 5)
        assert.deepEqual(invoiceData.items, [{ description: 'Remera', units: 2, unitValue: 500, iva: 21 }])
    }
})

test('a Factura A request asks for the VAT condition', () => {
    const { invoiceData, missing } = orderToInvoice(order(company), inscripto)
    assert.equal(invoiceData.invoiceType, 'A')
    assert.equal(invoiceData.destinatary, 'Empresa SA')
    assert.equal(invoiceData.destinataryDocumentType, '80')
    assert.equal(invoiceData.destinataryVatCondition, undefined)
    assert.deepEqual(missing, ['Falta la condición frente al IVA del comprador'])
    assert.equal(orderToInvoice(order(company), monotributo).invoiceData.invoiceType, 'C')
})

test('a Factura A with a DNI asks for the CUIT', () => {
    const { missing } = orderToInvoice(order({ ...company, contact_identification: '30111222' }), inscripto)
    assert.deepEqual(missing, ['Falta el CUIT del comprador para la factura A'])
})

test('discount and shipping are items and add up to the order total', () => {
    const { invoiceData, missing } = orderToInvoice(order({ discount: '100.10', total: '1400.00' }), inscripto)
    assert.deepEqual(missing, [])
    assert.deepEqual(invoiceData.items.slice(1), [
        { description: 'Descuento', units: 1, unitValue: -100.1, iva: 21 },
        { description: 'Envío', units: 1, unitValue: 500.1, iva: 21 },
    ])
    assert.equal(sum(invoiceData), 1400)
})

test('skips free products', () => {
    const products = [{ name: 'Remera', quantity: 2, price: '500.00' }, { name: 'Regalo', quantity: 1, price: '0.00' }]
    const { invoiceData, missing } = orderToInvoice(order({ products }), inscripto)
    assert.equal(invoiceData.items.length, 1)
    assert.deepEqual(missing, [])
})

test('says what is missing', () => {
    const missing = (overrides) => orderToInvoice(order(overrides), inscripto).missing
    assert.deepEqual(missing({ contact_identification: null }), ['Falta un DNI o CUIT válido del comprador'])
    assert.deepEqual(missing({ contact_identification: '123' }), ['Falta un DNI o CUIT válido del comprador'])
    assert.deepEqual(missing({ contact_name: null, billing_name: null }), ['Falta el nombre del comprador'])
    assert.deepEqual(missing({ currency: 'USD' }), ['La venta no está en pesos argentinos'])
    assert.deepEqual(missing({ total: '0.00', discount: '1000.00' }), ['La venta no tiene un importe para facturar'])
    assert.deepEqual(missing({ total: '900.00' }), ['Los importes de los productos no coinciden con el total de la venta'])
    assert.deepEqual(missing({ subtotal: '800.00' }), ['Los importes de los productos no coinciden con el total de la venta'])
})

test('only paid orders that were not cancelled can be invoiced', () => {
    assert.equal(isPaid(order()), true)
    assert.equal(isPaid(order({ status: 'cancelled' })), false)
    for (const payment_status of ['pending', 'authorized', 'partially_paid', 'refunded', 'voided', 'abandoned']) {
        assert.equal(isPaid(order({ payment_status })), false)
    }
})
