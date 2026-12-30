import balanceModel from '../models/invoicer/Balance';

const getPeriodStart = () => {
    const lastYear = new Date()
    lastYear.setFullYear(lastYear.getFullYear() - 1)
    return lastYear
}

class BalanceService {
    static async getCurrentYearBalances(cuitId) {
        const balances = await balanceModel.find({cuit: cuitId, date: {$gte: getPeriodStart()}})
        return balances.map((balance)=> balance.toJSON())
    }
    // La suma de esos mismos importes
    static async getLastYearTotal(cuitId) {
        const [result] = await balanceModel.aggregate([
            // aggregate no convierte los tipos: el CUIT se guarda como texto
            {$match: {cuit: String(cuitId), date: {$gte: getPeriodStart()}}},
            {$group: {_id: null, total: {$sum: '$amount'}}},
        ])
        return result?.total ?? 0
    }
    // Lo mismo para varios CUIT, en una sola consulta: { [cuitId]: total }
    static async getLastYearTotals(cuitIds) {
        const totals = await balanceModel.aggregate([
            {$match: {cuit: {$in: cuitIds.map(String)}, date: {$gte: getPeriodStart()}}},
            {$group: {_id: '$cuit', total: {$sum: '$amount'}}},
        ])
        return Object.fromEntries(totals.map(({_id, total}) => [_id, total]))
    }
    static async create(balance) {
        const createdBalance = await balanceModel.create(balance)
        return createdBalance
    }
    static async batchCreation(balances, cuitId) {
        try {
            const formatedBalances = balances.map((balance) => ({
                date: balance.date,
                amount: balance.amount,
                cuit: cuitId
            }))
            await balanceModel.insertMany(formatedBalances)
        } catch (err) {
            console.log('Could not create cuit balances',err.message)
            throw err
        }
    }
}

export default BalanceService