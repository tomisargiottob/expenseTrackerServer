import test from 'node:test'
import assert from 'node:assert/strict'
import CuitController from '../src/controllers/invoicer/cuit'
import cuitModel from '../src/models/invoicer/Cuit'
import invoiceModel from '../src/models/invoicer/Invoice'

const OWNER = 'org-owner'
const saved = {
    fullname: 'Ana', address: 'Calle 1', registerType: 'MONOTRIBUTO', salePoint: '00002',
    initAct: new Date('2020-03-01T00:00:00.000Z'), vat: 21,
}
const valid = { ...saved, address: ' Calle 2 ', salePoint: '00003', initAct: '2020-03-01T00:00:00.000Z' }
let cuit
let calls
let freezeFails

// Solo la organización dueña encuentra el CUIT
cuitModel.findOne = ({ organization }) => ({
    select: async () => (organization === OWNER ? { _id: 'c1', toJSON: () => ({ ...cuit }) } : null),
})
cuitModel.updateOne = async (filter, update) => {
    calls.push(['cuit', filter, update])
    Object.assign(cuit, update.$set)
    Object.keys(update.$unset || {}).forEach((key) => { delete cuit[key] })
    return { matchedCount: 1 }
}
invoiceModel.updateMany = async (filter, update) => {
    if (freezeFails) throw new Error('sin conexión')
    calls.push(['invoices', filter, update])
}

const update = async (body, organization = OWNER) => {
    cuit = { ...saved, cuit: '20-11111111-2', organization: OWNER, monotributoCategory: 'B' }
    calls = []
    const res = {
        locals: { user: { organization } },
        status(code) { this.statusCode = code; return this },
        json(data) { this.body = data; return this },
    }
    await CuitController.updateCuit({ params: { id: 'c1' }, body }, res)
    return res
}

test('keeps the previous data in the issued invoices before updating the CUIT', async () => {
    const res = await update(valid)
    assert.equal(res.statusCode, 200)
    assert.deepEqual(calls, [
        ['invoices', { cuit: 'c1', issuer: { $exists: false } }, { issuer: saved }],
        ['cuit', { organization: OWNER, _id: 'c1' }, { $set: { ...saved, address: 'Calle 2', salePoint: '00003' } }],
    ])
    assert.equal(res.body.salePoint, '00003')
    assert.equal(res.body.monotributoCategory, 'B')
    assert.equal(res.body.id, 'c1')
})

test('does not update the CUIT if the invoices could not keep their data', async () => {
    freezeFails = true
    try {
        assert.equal((await update(valid)).statusCode, 500)
        assert.equal(calls.length, 0)
    } finally {
        freezeFails = false
    }
})

test('ignores the CUIT and everything else that cannot be edited', async () => {
    const res = await update({
        ...valid, cuit: '20-99999999-9', organization: 'org-other', delegated: true, delegationApprovedAt: new Date(),
        certificate: 'c', privateKey: 'k',
    })
    assert.equal(res.statusCode, 200)
    assert.deepEqual(Object.keys(calls[1][2].$set).sort(), Object.keys(saved).sort())
    assert.equal(res.body.cuit, '20-11111111-2')
})

test('a monotributista can change or clear the category', async () => {
    assert.equal((await update({ ...valid, monotributoCategory: 'K' })).body.monotributoCategory, 'K')
    assert.equal((await update({ ...valid, monotributoCategory: null })).body.monotributoCategory, null)
})

test('the phone is saved without separators or prefixes, and can be cleared', async () => {
    for (const phone of ['351 123-4567', '+54 9 351 123 4567', '5493511234567', '0351 1234567', '(351) 1234567']) {
        assert.equal((await update({ ...valid, phone })).body.phone, '3511234567', phone)
    }
    for (const phone of [null, '', ' ']) assert.equal((await update({ ...valid, phone })).body.phone, null)
    // Si no llega, queda el que tenía
    await update(valid)
    assert.equal('phone' in calls[1][2].$set, false)
})

test('a responsable inscripto loses the Monotributo category', async () => {
    for (const change of [{}, { monotributoCategory: 'K' }]) {
        const res = await update({ ...valid, ...change, registerType: 'RESPONSABLE_INSCRIPTO' })
        assert.equal(res.statusCode, 200)
        assert.equal('monotributoCategory' in res.body, false)
    }
})

test('rejects invalid data without changing anything', async () => {
    for (const change of [
        { fullname: ' ' }, { fullname: { $ne: null } }, { address: '' }, { address: undefined },
        { registerType: 'OTRO' }, { salePoint: '3' }, { salePoint: '000003' }, { salePoint: ['00003'] }, { salePoint: 3 },
        { initAct: '' }, { initAct: 'ayer' }, { initAct: null }, { vat: 20 }, { vat: '21' }, { vat: undefined },
        { monotributoCategory: 'L' }, { monotributoCategory: '' }, { monotributoCategory: { $ne: null } },
        { phone: '1234567' }, { phone: '351 15 1234567' }, { phone: '15 1234 5678' }, { phone: 'abc' }, { phone: 3511234567 }, { phone: { $ne: null } },
    ]) {
        const res = await update({ ...valid, ...change })
        assert.equal(res.statusCode, 400, JSON.stringify(change))
        assert.ok(res.body.message)
        assert.equal(calls.length, 0)
    }
})

test('does not update a CUIT from another organization', async () => {
    assert.equal((await update(valid, 'org-other')).statusCode, 404)
    assert.equal(calls.length, 0)
})
