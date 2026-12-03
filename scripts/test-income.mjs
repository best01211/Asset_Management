import assert from 'node:assert/strict'
import { averageIncome, dueDate, expectedIncome, monthlyIncome, recurringStatus, seoulDay, validateIncome, validateRecurring } from '../src/lib/income.ts'

const r = (id, amount, at, extra = {}) => ({ id, category_id: 'salary', account_id: 'bank', amount_minor: String(amount), received_at: at,
  payer: '', memo: '', recurring_id: null, recurring_month: null, reversed: false, reversal_reason: null, ...extra })

// Seoul days: 23:30 UTC on Nov 30 is Dec 1 in Seoul.
assert.equal(seoulDay('2026-11-30T23:30:00Z'), '2026-12-01')
assert.equal(dueDate({ day_of_month: 31 }, '2027-02'), '2027-02-28')
assert.equal(dueDate({ day_of_month: 5 }, '2026-12'), '2026-12-05')

const records = [
  r('a', 3000000, '2026-09-25T01:00:00Z'), r('b', 3000000, '2026-10-24T01:00:00Z'), r('c', 50000, '2026-10-30T01:00:00Z'),
  r('d', 999, '2026-11-02T01:00:00Z', { reversed: true }), r('e', 3200000, '2026-11-30T23:30:00Z'), r('f', 3000000, '2026-12-01T01:00:00Z'),
]
const months = monthlyIncome(records, '2026-12', 4)
assert.deepEqual(months.map((m) => [m.month, m.amount, m.count]), [
  ['2026-09', 3000000n, 1], ['2026-10', 3050000n, 2], ['2026-11', 0n, 0], ['2026-12', 6200000n, 2]])
// Last three finished months from the first receipt; November counts as 0, December is not finished.
assert.deepEqual(averageIncome(records, '2026-12-03'), { average: 2016666n, months: ['2026-09', '2026-10', '2026-11'] })
assert.deepEqual(averageIncome([r('x', 1000, '2026-10-05T01:00:00Z')], '2026-12-03'), { average: 500n, months: ['2026-10', '2026-11'] })
assert.deepEqual(averageIncome([r('x', 1000, '2026-12-01T01:00:00Z')], '2026-12-03'), { average: null, months: [] })

const plans = [
  { id: 'p', name: '월급', category_id: 'salary', account_id: 'bank', amount_minor: '3000000', day_of_month: 25, starts_on: '2026-10-01', active: true, version: 1 },
  { id: 'q', name: '용돈', category_id: 'gift', account_id: 'bank', amount_minor: '100000', day_of_month: 1, starts_on: '2026-12-01', active: true, version: 1 },
  { id: 's', name: '중단', category_id: 'gift', account_id: 'bank', amount_minor: '1', day_of_month: 1, starts_on: '2026-01-01', active: false, version: 2 },
]
const got = [r('g', 3000000, '2026-11-25T01:00:00Z', { recurring_id: 'p', recurring_month: '2026-11' })]
assert.deepEqual(recurringStatus(plans, got, '2026-11', '2026-12-03').map((x) => [x.plan.id, x.state]), [['p', 'received']])
assert.deepEqual(recurringStatus(plans, got, '2026-12', '2026-12-03').map((x) => [x.plan.id, x.due, x.state]), [['q', '2026-12-01', 'overdue'], ['p', '2026-12-25', 'upcoming']])
assert.equal(recurringStatus(plans, got, '2026-12', '2026-12-25')[1].state, 'today')
// A reversed receipt leaves the month unpaid.
assert.equal(recurringStatus(plans, [{ ...got[0], reversed: true }], '2026-11', '2026-12-03')[0].state, 'overdue')

const expected = expectedIncome(plans, [r('h', 100000, '2026-12-01T01:00:00Z', { recurring_id: 'q', recurring_month: '2026-12' })], '2026-12', 2, '2026-12-03')
assert.deepEqual(expected.map((e) => [e.month, e.label, e.amount]), [['2026-12', '월급', 3000000n], ['2027-01', '용돈', 100000n], ['2027-01', '월급', 3000000n]])

const input = { category_id: 'salary', account_id: 'bank', amount_minor: '3000000', received_on: '2026-12-03', payer: '', memo: '' }
assert.equal(validateIncome(input, '2026-12-03'), null)
assert.match(validateIncome({ ...input, received_on: '2026-12-04' }, '2026-12-03'), /오늘까지/)
assert.match(validateIncome({ ...input, amount_minor: '0' }, '2026-12-03'), /1원/)
assert.match(validateIncome({ ...input, category_id: '' }, '2026-12-03'), /분류/)
const plan = { name: '월급', category_id: 'salary', account_id: 'bank', amount_minor: '3000000', day_of_month: '25', starts_on: '2026-12' }
assert.equal(validateRecurring(plan), null)
assert.match(validateRecurring({ ...plan, day_of_month: '32' }), /1~31/)
assert.match(validateRecurring({ ...plan, name: ' ' }), /이름/)
console.log('income math ok')
