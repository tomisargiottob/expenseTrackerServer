import test from 'node:test'
import assert from 'node:assert/strict'
import { isInvoiceable, isPaid, isReturned, paymentToInvoice } from '../src/services/mercadopago/paymentToInvoice'

const registered = { registerType: 'RESPONSABLE_INSCRIPTO', vat: 21 }
const monotributo = { registerType: 'MONOTRIBUTO', vat: 0 }
const account = { accountId: '1', includeTransfers: false }
const payment = (overrides) => ({
    id: 123456789, collector_id: 1, status: 'approved', operation_type: 'regular_payment', payment_type_id: 'credit_card',
    currency_id: 'ARS', description: 'Remera', transaction_amount: 1000.5, transaction_amount_refunded: 0, coupon_amount: 0,
    payer: { id: 7, first_name: null, last_name: null, identification: { type: null, number: null } }, ...overrides,
})
const payer = (type, number, name = 'Ana') => ({ payer: { id: 7, first_name: name, last_name: name && 'Pérez', identification: { type, number } } })
const transfer = { operation_type: 'money_transfer', payment_type_id: 'account_money' }
const bankTransfer = { operation_type: 'account_fund', payment_type_id: 'bank_transfer', payer: { id: 1, first_name: 'Vendedor', identification: { type: 'DNI', number: '20111222' } } }

test('shows what the account collected, and transfers only when they were turned on', () => {
    for (const [overrides, expected, withTransfers = expected] of [
        [{}, true],
        [{ operation_type: 'pos_payment' }, true],
        [{ operation_type: 'recurring_payment' }, true],
        // Un pago con QR desde la aplicación de un banco es una venta, no una transferencia
        [{ payment_type_id: 'bank_transfer' }, true],
        [transfer, false, true],
        [bankTransfer, false, true],
        [{ operation_type: 'account_fund', payment_type_id: 'debit_card' }, false],
        [{ operation_type: 'investment' }, false],
        [{ operation_type: 'money_exchange' }, false],
        [{ operation_type: undefined }, false],
        // Lo que la cuenta le pagó a otro
        [{ collector_id: 2 }, false],
        [{ collector_id: undefined }, false],
        [{ order: { type: 'mercadolibre', id: 5 } }, false],
        [{ order: { type: 'mercadopago', id: 5 } }, true],
    ]) {
        const label = JSON.stringify(overrides)
        assert.equal(isInvoiceable(payment(overrides), account), expected, label)
        assert.equal(isInvoiceable(payment(overrides), { ...account, includeTransfers: true }), withTransfers, label)
    }
})

test('a payment without the buyer data goes to an unidentified final consumer', () => {
    const { invoiceData, total, missing, customer } = paymentToInvoice(payment(), registered)
    assert.deepEqual(invoiceData, {
        invoiceType: 'B', destinatary: 'Consumidor Final', destinataryDocumentType: '99', destinataryDocument: '0', destinataryVatCondition: 5,
        destinataryAddress: '', items: [{ description: 'Remera', units: 1, unitValue: 1000.5, iva: 21 }],
    })
    assert.equal(total, 1000.5)
    assert.equal(customer, 'Consumidor Final')
    assert.deepEqual(missing, [])
    assert.equal(paymentToInvoice(payment({ payer: undefined }), monotributo).invoiceData.invoiceType, 'C')
    // Con el documento solo no alcanza para identificarlo
    assert.equal(paymentToInvoice(payment(payer('DNI', '30111222', null)), registered).invoiceData.destinataryDocumentType, '99')
})

test('identifies the buyer when the data is there, and never guesses the VAT condition', () => {
    const getRecipient = (overrides, cuit = registered) => {
        const { invoiceData, missing } = paymentToInvoice(payment(overrides), cuit)
        return [invoiceData.invoiceType, invoiceData.destinatary, invoiceData.destinataryDocumentType, invoiceData.destinataryDocument, invoiceData.destinataryVatCondition, missing]
    }
    assert.deepEqual(getRecipient(payer('DNI', '30.111.222')), ['B', 'Ana Pérez', '96', '30111222', 5, []])
    assert.deepEqual(getRecipient(payer('CUIL', '27301112225')), ['B', 'Ana Pérez', '96', '30111222', 5, []])
    const missing = ['Falta la condición frente al IVA del comprador']
    assert.deepEqual(getRecipient(payer('CUIT', '30111111118')), ['A', 'Ana Pérez', '80', '30111111118', undefined, missing])
    assert.deepEqual(getRecipient(payer('CUIT', '30111111118'), monotributo), ['C', 'Ana Pérez', '80', '30111111118', undefined, missing])
})

test('the buyer has to be identified from the amount that ARCA sets', () => {
    const getMissing = (amount, overrides) => paymentToInvoice(payment({ transaction_amount: amount, ...overrides }), registered).missing
    assert.deepEqual(getMissing(9999999.99), [])
    assert.match(getMissing(10000000)[0], /ARCA pide el nombre y el documento/)
    assert.match(getMissing(10000000, payer('DNI', '30111222', null))[0], /ARCA pide el nombre y el documento/)
    assert.deepEqual(getMissing(10000000, payer('DNI', '30111222')), [])
})

test('a bank transfer is never invoiced to the seller', () => {
    const { invoiceData, customer } = paymentToInvoice(payment({ ...bankTransfer, description: 'Bank Transfer' }), registered)
    assert.equal(invoiceData.destinatary, 'Consumidor Final')
    assert.equal(invoiceData.destinataryDocument, '0')
    assert.equal(invoiceData.items[0].description, 'Venta')
    assert.equal(customer, 'Consumidor Final')
})

test('says what has to be reviewed', () => {
    for (const [overrides, message] of [
        [{ transaction_amount_refunded: 100 }, /devolución parcial/],
        [{ coupon_amount: '50.00' }, /cupón/],
        [{ shipping_amount: 200 }, /envío/],
        [{ currency_id: 'USD' }, /pesos argentinos/],
        [{ transaction_amount: 0 }, /no tiene un importe/],
    ]) {
        const { missing } = paymentToInvoice(payment(overrides), registered)
        assert.equal(missing.length, 1)
        assert.match(missing[0], message)
    }
    assert.equal(paymentToInvoice(payment({ shipping_amount: 200 }), registered).total, 1200.5)
    assert.equal(paymentToInvoice(payment({ description: ' ' }), registered).invoiceData.items[0].description, 'Venta')
})

test('only approved payments can be invoiced', () => {
    assert.deepEqual(['approved', 'pending', 'refunded', 'charged_back', 'in_mediation'].filter((status) => isPaid({ status })), ['approved'])
    assert.equal(isReturned(payment()), false)
    assert.equal(isReturned(payment({ status: 'refunded' })), true)
    assert.equal(isReturned(payment({ transaction_amount_refunded: 1 })), true)
})
