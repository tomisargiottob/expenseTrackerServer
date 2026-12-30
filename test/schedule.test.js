import test from 'node:test'
import assert from 'node:assert/strict'
import { getFirstDate, getNextDate, skipPastDates } from '../src/utils/schedule'
import { getArgentineHour } from '../src/utils/dates'

const day = (text) => new Date(`${text}T00:00:00.000Z`)
const format = (date) => date.toISOString().slice(0, 10)
const list = (schedule, from, count) => {
    const dates = [getFirstDate(schedule, day(from))]
    while (dates.length < count) dates.push(getNextDate(schedule, dates[dates.length - 1]))
    return dates.map(format)
}
const month = (monthDay, interval = 1) => ({ unit: 'MONTH', interval, monthDay })
const week = (weekday, interval = 1) => ({ unit: 'WEEK', interval, weekday })

test('the day 31 falls on the last day of the shorter months, and comes back', () => {
    assert.deepEqual(list(month(31), '2027-01-15', 5), ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31'])
    // Bisiesto
    assert.deepEqual(list(month(30), '2028-01-31', 3), ['2028-02-29', '2028-03-30', '2028-04-30'])
})

test('starts on the first date from the chosen one, inclusive', () => {
    assert.deepEqual(list(month(10), '2026-12-10', 2), ['2026-12-10', '2027-01-10'])
    assert.deepEqual(list(month(10), '2026-12-11', 2), ['2027-01-10', '2027-02-10'])
    // El 30 de diciembre de 2026 es miércoles
    assert.deepEqual(list(week(3), '2026-12-30', 2), ['2026-12-30', '2027-01-06'])
    assert.deepEqual(list(week(1), '2026-12-30', 2), ['2027-01-04', '2027-01-11'])
    assert.deepEqual(list(week(0), '2026-12-30', 1), ['2027-01-03'])
})

test('repeats every several weeks or months', () => {
    assert.deepEqual(list(week(1, 2), '2026-12-30', 3), ['2027-01-04', '2027-01-18', '2027-02-01'])
    assert.deepEqual(list(month(31, 3), '2026-11-01', 3), ['2026-11-30', '2027-02-28', '2027-05-31'])
    assert.deepEqual(list(month(29, 12), '2027-02-01', 3), ['2027-02-28', '2028-02-29', '2029-02-28'])
})

test('skipping the past dates keeps the rhythm', () => {
    const skip = (schedule, date, today) => format(skipPastDates(schedule, day(date), day(today)))
    assert.equal(skip(week(1, 2), '2027-01-04', '2027-01-11'), '2027-01-18')
    assert.equal(skip(month(31), '2027-01-31', '2027-02-28'), '2027-02-28')
    assert.equal(skip(month(10), '2027-01-10', '2026-12-30'), '2027-01-10')
})

test('the hour is the one in Argentina', () => {
    assert.equal(getArgentineHour(new Date('2026-12-30T10:59:00.000Z')), 7)
    assert.equal(getArgentineHour(new Date('2026-12-30T11:00:00.000Z')), 8)
    assert.equal(getArgentineHour(new Date('2026-12-30T03:00:00.000Z')), 0)
})
