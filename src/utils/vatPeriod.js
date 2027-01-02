import { vatDueDates } from '../constants/vatDueDates'
import { toArgentineDay } from './dates'

// Los períodos de IVA son meses, con el formato yyyy-MM
export const isPeriod = (value) => typeof value === 'string' && /^20\d{2}-(0[1-9]|1[0-2])$/.test(value)

const getMonth = (day, offset = 0) =>
    new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + offset, 1)).toISOString().slice(0, 7)

export const getCurrentMonth = (now = new Date()) => getMonth(toArgentineDay(now))

// Primer día del período y primer día del siguiente. Las fechas de las facturas son días guardados como medianoche UTC
export const getPeriodRange = (period) => {
    const start = new Date(`${period}-01T00:00:00.000Z`)
    return { $gte: start, $lt: new Date(`${getMonth(start, 1)}-01T00:00:00.000Z`) }
}

// El que hay que presentar: el mes anterior y, cuando ya venció para todos los CUIT, el mes en curso
export const getVatPeriod = (now = new Date()) => {
    const today = toArgentineDay(now)
    const previous = getMonth(today, -1)
    const lastDueDate = vatDueDates[previous]?.at(-1)
    return lastDueDate && today > new Date(lastDueDate) ? getMonth(today) : previous
}

export const getVatDueDate = (period, { cuit }) => {
    const lastDigit = Number(String(cuit).replace(/\D/g, '').slice(-1) || NaN)
    const dueDate = vatDueDates[period]?.[Math.floor(lastDigit / 2)]
    return dueDate ? new Date(dueDate) : null
}
