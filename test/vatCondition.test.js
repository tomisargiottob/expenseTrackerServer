import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveVatCondition } from '../src/utils/vatCondition'

const resolve = (invoiceType, destinataryVatCondition, destinataryDocumentType = '80') =>
    resolveVatCondition({ invoiceType, destinataryVatCondition, destinataryDocumentType })

test('accepts the conditions allowed for each invoice class', () => {
    assert.equal(resolve('A', 1), 1)
    assert.equal(resolve('A', '6'), 6)
    assert.equal(resolve('B', 5), 5)
    assert.equal(resolve('C', 1), 1)
    assert.equal(resolve('C', 5), 5)
    assert.equal(resolve('NOTA_CREDITO_A', 1), 1)
    assert.equal(resolve('c', 4), 4)
})

test('rejects conditions that do not match the class', () => {
    assert.throws(() => resolve('A', 5), /no es válida para un comprobante A/)
    assert.throws(() => resolve('B', 1), /no es válida para un comprobante B/)
    assert.throws(() => resolve('NOTA_CREDITO_B', 6), /no es válida/)
    assert.throws(() => resolve('C', 99), /no es válida/)
    assert.throws(() => resolve('C', 'abc'), /no es válida/)
})

test('defaults to final consumer only for a DNI on class B or C', () => {
    assert.equal(resolve('B', undefined, '96'), 5)
    assert.equal(resolve('C', '', 96), 5)
    assert.equal(resolve('NOTA_CREDITO_C', null, '96'), 5)
    assert.throws(() => resolve('A', undefined, '96'), /Indicá la condición/)
    assert.throws(() => resolve('C', undefined, '80'), /Indicá la condición/)
})
