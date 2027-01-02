import { SCHEDULE_UNIT } from '../constants/recurringInvoices'

const DAY = 24 * 60 * 60 * 1000

// Todas las fechas son días guardados como medianoche UTC. Ver dates.js.
// Las reglas se repiten en el frontend (layouts/RecurringInvoices/schedule.ts). Si cambia una, cambiar la otra

// Si el mes no tiene ese día, el último
const getMonthDate = (year, month, monthDay) => {
    const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
    return new Date(Date.UTC(year, month, Math.min(monthDay, lastDay)))
}

const addMonths = (date, months, monthDay) => getMonthDate(date.getUTCFullYear(), date.getUTCMonth() + months, monthDay)

const addDays = (date, days) => new Date(date.getTime() + days * DAY)

// La primera fecha que corresponde, desde el día indicado inclusive
export const getFirstDate = ({ unit, weekday, monthDay }, from) => {
    if (unit === SCHEDULE_UNIT.WEEK) return addDays(from, (weekday - from.getUTCDay() + 7) % 7)
    const sameMonth = addMonths(from, 0, monthDay)
    return sameMonth < from ? addMonths(from, 1, monthDay) : sameMonth
}

// La que sigue a una fecha de la agenda. Usa el día elegido: después del 28 de febrero viene el 31 de marzo
export const getNextDate = ({ unit, interval, monthDay }, date) =>
    (unit === SCHEDULE_UNIT.WEEK ? addDays(date, interval * 7) : addMonths(date, interval, monthDay))

// Saltea las que ya pasaron, sin perder el ritmo: cada 2 semanas sigue siendo cada 2 semanas
export const skipPastDates = (schedule, date, today) => {
    let next = date
    while (next < today) next = getNextDate(schedule, next)
    return next
}
