import errors from 'common-errors'
import purchaseVatModel from '../models/invoicer/PurchaseVat'
import { toArgentineDay } from '../utils/dates'
import { roundDecimals } from '../utils/invoiceTotals'
import { getCurrentMonth, getPeriodRange, isPeriod } from '../utils/vatPeriod'

const SOURCES = ['ARCA', 'MANUAL']
const MAX_AMOUNT = 1e12

// Con más notas de crédito que facturas, el total es negativo
export const parsePurchaseVat = ({ period, amount, source }, now = new Date()) => {
    if (!isPeriod(period) || period > getCurrentMonth(now)) throw new errors.ValidationError('El mes de las compras no es válido')
    if (typeof amount !== 'number' || !Number.isFinite(amount) || Math.abs(amount) > MAX_AMOUNT) {
        throw new errors.ValidationError('Ingresá el importe de IVA de las compras')
    }
    if (!SOURCES.includes(source)) throw new errors.ValidationError('El origen de las compras no es válido')
    return { period, amount: roundDecimals(amount), source }
}

// Las que se cargaron antes de que terminara el mes pueden estar incompletas
const toPurchases = ({ period, amount, source, updatedAt }) => ({
    amount, source, updatedAt, complete: toArgentineDay(updatedAt) >= getPeriodRange(period).$lt,
})

class PurchaseVatService {
    // Reemplaza lo que ya estaba cargado de ese mes
    static async save(cuitId, { period, amount, source }, now = new Date()) {
        const purchases = { amount, source, updatedAt: now }
        await purchaseVatModel.updateOne({ cuit: String(cuitId), period }, { $set: purchases }, { upsert: true })
        return toPurchases({ period, ...purchases })
    }
    // { [cuitId]: compras del período }
    static async getByCuit(cuitIds, period) {
        if (!cuitIds.length) return {}
        const found = await purchaseVatModel.find({ cuit: { $in: cuitIds.map(String) }, period }).lean()
        return Object.fromEntries(found.map((purchases) => [purchases.cuit, toPurchases(purchases)]))
    }
}

export default PurchaseVatService
