import test from 'node:test'
import assert from 'node:assert/strict'
import PurchaseVatController from '../src/controllers/invoicer/purchaseVat'
import CuitService from '../src/services/cuitService'
import PurchaseVatService, { parsePurchaseVat } from '../src/services/purchaseVatService'
import { vatDueDates } from '../src/constants/vatDueDates'
import { getPeriodRange, getVatDueDate, getVatPeriod } from '../src/utils/vatPeriod'
import cuitModel from '../src/models/invoicer/Cuit'
import purchaseVatModel from '../src/models/invoicer/PurchaseVat'

const OWNER = 'org-owner'
let registerType
let saved
cuitModel.findOne = ({ organization }) => ({
    select: async () => (organization === OWNER ? { _id: 'c1', toJSON: () => ({ registerType }) } : null),
})
purchaseVatModel.updateOne = async (...args) => { saved.push(args) }

const update = async ({ period = '2026-11', body = { amount: 1500.456, source: 'ARCA' }, organization = OWNER } = {}) => {
    saved = []
    const res = {
        locals: { user: { organization } },
        status(code) { this.statusCode = code; return this },
        json(data) { this.body = data; return this },
    }
    await PurchaseVatController.update({ params: { id: 'c1', period }, body }, res)
    return res
}

test('saves the purchases of a month, replacing the previous ones', async () => {
    registerType = 'RESPONSABLE_INSCRIPTO'
    const res = await update()
    assert.equal(res.statusCode, 200)
    const [[filter, changes, options]] = saved
    assert.deepEqual(filter, { cuit: 'c1', period: '2026-11' })
    assert.equal(changes.$set.amount, 1500.46)
    assert.deepEqual(options, { upsert: true })
    assert.equal(res.body.complete, true)
    assert.equal((await update({ body: { amount: 0, source: 'MANUAL' } })).body.amount, 0)
    // Con más notas de crédito que facturas
    assert.equal((await update({ body: { amount: -10, source: 'ARCA' } })).statusCode, 200)
})

test('does not save the purchases of another organization or of a monotributista', async () => {
    registerType = 'RESPONSABLE_INSCRIPTO'
    assert.equal((await update({ organization: 'org-other' })).statusCode, 404)
    assert.equal(saved.length, 0)
    registerType = 'MONOTRIBUTO'
    assert.equal((await update()).statusCode, 400)
    assert.equal(saved.length, 0)
})

test('rejects invalid purchases', async () => {
    registerType = 'RESPONSABLE_INSCRIPTO'
    for (const change of [
        { period: '2026-13' }, { period: '2026-1' }, { period: '2099-01' }, { period: { $ne: null } },
        ...['100', null, undefined, NaN, Infinity, 1e13, { $gt: 0 }].map((amount) => ({ body: { amount, source: 'ARCA' } })),
        { body: { amount: 1 } }, { body: { amount: 1, source: 'OTRO' } },
    ]) {
        const res = await update(change)
        assert.equal(res.statusCode, 400, JSON.stringify(change))
        assert.ok(res.body.message)
        assert.equal(saved.length, 0)
    }
})

test('the current month can be loaded, the next one cannot', () => {
    // 31/12 a las 22 en Argentina: en UTC ya es enero
    const now = new Date('2027-01-01T01:00:00.000Z')
    assert.equal(parsePurchaseVat({ period: '2026-12', amount: 1, source: 'ARCA' }, now).period, '2026-12')
    assert.throws(() => parsePurchaseVat({ period: '2027-01', amount: 1, source: 'ARCA' }, now))
})

test('purchases loaded before the month ends are incomplete', async () => {
    saved = []
    const purchases = { period: '2026-12', amount: 1, source: 'ARCA' }
    assert.equal((await PurchaseVatService.save('c1', purchases, new Date('2027-01-01T02:59:00.000Z'))).complete, false)
    assert.equal((await PurchaseVatService.save('c1', purchases, new Date('2027-01-01T03:01:00.000Z'))).complete, true)
})

test('the VAT period is the previous month until it is due for every CUIT', () => {
    assert.equal(getVatPeriod(new Date('2027-01-05T15:00:00.000Z')), '2026-12')
    // El último vencimiento es el 22/01: a las 23 en Argentina todavía es ese día
    assert.equal(getVatPeriod(new Date('2027-01-23T02:00:00.000Z')), '2026-12')
    assert.equal(getVatPeriod(new Date('2027-01-23T04:00:00.000Z')), '2027-01')
    assert.equal(getVatPeriod(new Date('2027-02-01T15:00:00.000Z')), '2027-01')
    // Sin las fechas de ese mes no se sabe si ya venció
    assert.equal(getVatPeriod(new Date('2030-03-30T15:00:00.000Z')), '2030-02')
})

test('the due date depends on the last digit of the CUIT', () => {
    const getDay = (cuit, period = '2026-12') => getVatDueDate(period, { cuit })?.toISOString().slice(0, 10)
    assert.deepEqual(['30-11111111-0', '30111111111', '30-11111111-3', '30-11111111-6', '30-11111111-9'].map((cuit) => getDay(cuit)),
        ['2027-01-18', '2027-01-18', '2027-01-19', '2027-01-21', '2027-01-22'])
    assert.equal(getDay('30-11111111-8', '2027-02'), '2027-03-29')
    assert.equal(getVatDueDate('2030-01', { cuit: '30-11111111-0' }), null)
    assert.equal(getVatDueDate('2026-12', { cuit: '' }), null)
})

test('every due date is a business day of the month after its period, in order', () => {
    for (const [period, dates] of Object.entries(vatDueDates)) {
        assert.equal(dates.length, 5)
        assert.deepEqual([...dates].sort(), dates)
        for (const date of dates) {
            assert.equal(date.slice(0, 7), getPeriodRange(period).$lt.toISOString().slice(0, 7))
            assert.ok(![0, 6].includes(new Date(date).getUTCDay()), date)
        }
    }
})

test('deleting a CUIT deletes its purchases', async () => {
    const { default: mongoose } = await import('mongoose')
    const deleted = []
    for (const model of Object.values(mongoose.models)) model.deleteMany = async (filter) => { deleted.push([model.modelName, filter]) }
    cuitModel.count = async () => 1
    cuitModel.findOneAndRemove = async () => {}
    await CuitService.delete(OWNER, 'c1')
    assert.ok(deleted.some(([name, filter]) => name === 'PurchaseVats' && filter.cuit === 'c1'))
})

test('november 2026 was already due on december 30', () => {
    assert.equal(getVatPeriod(new Date('2026-12-23T15:00:00.000Z')), '2026-11')
    assert.equal(getVatPeriod(new Date('2026-12-30T15:00:00.000Z')), '2026-12')
})
