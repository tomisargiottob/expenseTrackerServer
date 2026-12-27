import test from 'node:test'
import assert from 'node:assert/strict'
import CuitController from '../src/controllers/invoicer/cuit'
import CuitService from '../src/services/cuitService'
import cuitModel from '../src/models/invoicer/Cuit'
import organizationModel from '../src/models/Organization'

const OWNER = 'org-owner'
let cuit
let updates

// Solo la organización dueña encuentra el CUIT
cuitModel.findOne = ({ organization }) => ({
    select: async () => (organization === OWNER ? { _id: 'c1', toJSON: () => ({ ...cuit }) } : null),
})
cuitModel.updateOne = async (filter, update) => {
    updates.push([filter, update])
    Object.assign(cuit, update)
    return { matchedCount: 1 }
}

const call = async (action, body, organization = OWNER) => {
    const res = {
        locals: { user: { organization } },
        status(code) { this.statusCode = code; return this },
        json(data) { this.body = data; return this },
    }
    await action({ params: { id: 'c1' }, body }, res)
    return res
}
const update = (monotributoCategory, { registerType = 'MONOTRIBUTO', organization } = {}) => {
    cuit = { registerType, monotributoCategory: 'B' }
    updates = []
    return call(CuitController.updateMonotributoCategory, { monotributoCategory }, organization)
}

test('saves the category and returns the updated CUIT', async () => {
    const res = await update('D')
    assert.equal(res.statusCode, 200)
    assert.equal(res.body.monotributoCategory, 'D')
    assert.equal(res.body.id, 'c1')
    assert.deepEqual(updates, [[{ organization: OWNER, _id: 'c1' }, { monotributoCategory: 'D' }]])
})

test('null clears the category', async () => {
    const res = await update(null)
    assert.equal(res.statusCode, 200)
    assert.equal(res.body.monotributoCategory, null)
})

test('rejects anything that is not a category', async () => {
    for (const value of ['L', 'a', '', undefined, 1, ['A'], { $ne: null }]) {
        assert.equal((await update(value)).statusCode, 400, JSON.stringify(value))
        assert.equal(updates.length, 0)
    }
})

test('a responsable inscripto has no category', async () => {
    assert.equal((await update('A', { registerType: 'RESPONSABLE_INSCRIPTO' })).statusCode, 400)
    assert.equal(updates.length, 0)
})

test('does not update a CUIT from another organization', async () => {
    assert.equal((await update('A', { organization: 'org-other' })).statusCode, 404)
    assert.equal(updates.length, 0)
})

test('the category is optional when creating a CUIT', async () => {
    const created = []
    CuitService.count = async () => 0
    CuitService.create = async (data) => { created.push(data) }
    organizationModel.findById = async () => ({ maxCuits: 5 })
    const add = (data) => call(CuitController.addCuit, { cuit: '20-11111111-2', certificate: 'c', privateKey: 'k', registerType: 'MONOTRIBUTO', ...data })

    assert.equal((await add({ monotributoCategory: 'C' })).statusCode, 200)
    assert.equal((await add({})).statusCode, 200)
    assert.equal((await add({ monotributoCategory: '' })).statusCode, 200)
    assert.equal((await add({ monotributoCategory: 'C', registerType: 'RESPONSABLE_INSCRIPTO' })).statusCode, 200)
    assert.deepEqual(created.map(({ monotributoCategory }) => monotributoCategory), ['C', undefined, undefined, undefined])

    assert.equal((await add({ monotributoCategory: 'Z' })).statusCode, 400)
    assert.equal(created.length, 4)
})
