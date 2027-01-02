import errors from 'common-errors'
import { monotributoLimits } from '../constants/AFIP'
import cuitModel from '../models/invoicer/Cuit'
import userModel from '../models/User'
import BalanceService from './balanceService'
import MailService from './mailingService'

// Los límites se repiten en el frontend (layouts/MonotributoAlerts)
const MAX_ALERTS = 5
const MAX_PERCENT = 100
// Un porcentaje se vuelve a avisar solo después de bajar más que esto: si no, un total que oscila repetiría el correo
const REARM_MARGIN = 5

const mailService = new MailService()

export const parseAlerts = (value) => {
    if (!Array.isArray(value) || !value.every((percent) => Number.isInteger(percent) && percent >= 1 && percent <= MAX_PERCENT)) {
        throw new errors.ValidationError(`Cada alerta tiene que ser un número entero del 1 al ${MAX_PERCENT}`)
    }
    const alerts = [...new Set(value)].sort((previous, next) => previous - next)
    if (alerts.length > MAX_ALERTS) throw new errors.ValidationError(`Podés configurar hasta ${MAX_ALERTS} alertas`)
    return alerts
}

// Sin categoría no hay tope contra el cual comparar
const getLimit = ({ registerType, monotributoCategory, monotributoAlerts }) =>
    (registerType === 'MONOTRIBUTO' && monotributoAlerts?.length ? monotributoLimits[monotributoCategory] : undefined)

const getPercent = (total, limit) => (total / limit) * 100

// La mayor de las alertas alcanzadas, o 0
const getReached = ({ monotributoAlerts }, percent) => Math.max(0, ...monotributoAlerts.filter((alert) => alert <= percent))

class MonotributoAlertService {
    // Se llama después de sumar facturación. No demora ni hace fallar la factura, que ya se emitió: solo registra el error
    static async check(cuit, added = 0) {
        try {
            const limit = getLimit(cuit)
            if (!limit) return
            const total = await BalanceService.getLastYearTotal(cuit._id)
            const percent = getPercent(total, limit)

            // Lo facturado baja solo, con los meses que salen del período: hay que mirar también cuánto era antes de sumar
            const lowest = Math.min(percent, getPercent(total - added, limit))
            await cuitModel.updateOne(
                { _id: cuit._id, monotributoAlerted: { $gt: lowest + REARM_MARGIN } },
                { monotributoAlerted: getReached(cuit, lowest) },
            )

            const reached = getReached(cuit, percent)
            if (!reached) return
            // Se marca antes de enviar: dos facturas a la vez no mandan dos correos
            const previous = await cuitModel.findOneAndUpdate(
                { _id: cuit._id, $or: [{ monotributoAlerted: null }, { monotributoAlerted: { $lt: reached } }] },
                { monotributoAlerted: reached },
            )
            if (!previous) return
            try {
                const users = await userModel.find({ organization: cuit.organization })
                await mailService.sendMonotributoAlert({ to: users.map(({ email }) => email), cuit, percent, total, limit })
            } catch (err) {
                // Queda pendiente para la próxima factura
                await cuitModel.updateOne({ _id: cuit._id, monotributoAlerted: reached }, { monotributoAlerted: previous.monotributoAlerted ?? 0 })
                throw err
            }
        } catch (err) {
            console.error(`No se pudo avisar cuánto facturó el CUIT ${cuit._id}: ${err.message}`)
        }
    }

    // Al cambiar la categoría o las alertas no se manda un correo: quien las cambia ve el aviso en la aplicación
    static async sync(cuit) {
        try {
            const limit = getLimit(cuit)
            if (!limit) return
            const total = await BalanceService.getLastYearTotal(cuit._id)
            await cuitModel.updateOne({ _id: cuit._id }, { monotributoAlerted: getReached(cuit, getPercent(total, limit)) })
        } catch (err) {
            console.error(`No se pudieron actualizar las alertas del CUIT ${cuit._id}: ${err.message}`)
        }
    }
}

export default MonotributoAlertService
