import test from 'node:test'
import assert from 'node:assert/strict'
import BalanceController from '../src/controllers/invoicer/balance'
import cuitModel from '../src/models/invoicer/Cuit'
import BalanceService from '../src/services/balanceService'

const OWNER = 'org-owner'
let touched

// Solo la organización dueña encuentra el CUIT
cuitModel.findOne = ({ organization }) => ({
    select: async () => organization === OWNER ? { _id: 'c1', toJSON: () => ({ organization }) } : null
})
BalanceService.batchCreation = async () => { touched = true }
BalanceService.getCurrentYearBalances = async () => { touched = true; return [{ amount: 10 }] }

const call = async (handler, organization) => {
    touched = false
    const res = {
        locals: { user: { organization } },
        status(code) { this.statusCode = code; return this },
        json(body) { this.body = body; return this },
    }
    await handler({ params: { id: 'c1' }, body: { balances: [{ date: '2026-01-01', amount: 10 }] } }, res)
    return res
}

for (const name of ['getAllBalances', 'batchBalanceCreate']) {
    test(`${name} rejects a CUIT from another organization`, async () => {
        const res = await call(BalanceController[name], 'org-other')
        assert.equal(res.statusCode, 404)
        assert.equal(touched, false)
    })

    test(`${name} works for the organization that owns the CUIT`, async () => {
        const res = await call(BalanceController[name], OWNER)
        assert.equal(res.statusCode, 200)
        assert.equal(touched, true)
    })
}
