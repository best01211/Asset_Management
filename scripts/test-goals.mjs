import assert from 'node:assert/strict'
import { addMonths, allocations, goalProgress, monthlyContributions, monthsLeft, savingsPlan, validateGoal } from '../src/lib/goals.ts'

const goal = { id: 'g', name: '여행', target_minor: '1200000', target_date: '2027-05-31', account_id: 'bank', status: 'active', version: 1, created_on: '2026-10-01', saved_minor: '300000' }
const c = (id, amount, day, goalId = 'g') => ({ id, goal_id: goalId, amount_minor: String(amount), contributed_on: day, note: '' })
const contributions = [c('a', 100000, '2026-10-05'), c('b', 100000, '2026-11-05'), c('d', 100000, '2026-12-01'), c('e', 999, '2026-12-01', 'other')]

assert.equal(addMonths('2026-12', 1), '2027-01')
assert.equal(addMonths('2027-01', -2), '2026-11')
// Months counts this month when the target day is still ahead.
assert.equal(monthsLeft('2026-12-03', '2026-12-31'), 1)
assert.equal(monthsLeft('2026-12-03', '2027-01-02'), 1)
assert.equal(monthsLeft('2026-12-03', '2027-05-31'), 6)
assert.equal(monthsLeft('2026-12-03', '2026-11-30'), 1)

assert.deepEqual(monthlyContributions(contributions, '2026-12-03', 3, 'g').map((m) => m.amount), [100000n, 100000n, 100000n])
assert.deepEqual(monthlyContributions(contributions, '2026-12-03', 2).map((m) => m.amount), [100000n, 100999n])

let p = goalProgress(goal, contributions, '2026-12-03')
assert.equal(p.remaining, 900000n)
assert.equal(p.percent, 25)
assert.equal(p.months, 6)
assert.equal(p.required, 150000n)
assert.equal(p.pace, 100000n)
// 900,000 at 100,000 a month: 9 deposits from December → 2027-08, after the May target.
assert.equal(p.projected, '2027-08')
assert.equal(p.state, 'behind')

// The starting amount on the creation day is not a pace; a goal made last month averages over two months.
p = goalProgress({ ...goal, created_on: '2026-12-03' }, [c('i', 300000, '2026-12-03')], '2026-12-03')
assert.equal(p.pace, null)
assert.equal(p.state, 'no_pace')
p = goalProgress({ ...goal, created_on: '2026-11-20' }, [c('i', 300000, '2026-11-20'), c('j', 100000, '2026-11-25'), c('k', 100000, '2026-12-01')], '2026-12-03')
assert.equal(p.pace, 100000n)
p = goalProgress({ ...goal, target_date: null }, contributions, '2026-12-03')
assert.equal(p.required, null)
assert.equal(p.state, 'on_track')
p = goalProgress(goal, [], '2026-12-03')
assert.equal(p.state, 'no_pace')
assert.equal(p.projected, null)
p = goalProgress({ ...goal, saved_minor: '1300000' }, [], '2026-12-03')
assert.equal(p.state, 'achieved')
assert.equal(p.remaining, 0n)
assert.equal(p.required, 0n)
assert.equal(p.percent, 100)
assert.equal(goalProgress({ ...goal, status: 'closed' }, [], '2026-12-03').state, 'closed')
// Remainders round up so the target is reached.
assert.equal(goalProgress({ ...goal, saved_minor: '0', target_minor: '1000000' }, [], '2026-12-03').required, 166667n)

const accounts = [{ id: 'bank', name: '통장', balance_minor: '500000' }, { id: 'x', name: '미확인', balance_minor: null }]
const goals = [goal, { ...goal, id: 'h', saved_minor: '250000' }, { ...goal, id: 'z', status: 'closed', saved_minor: '999' }]
const alloc = allocations(accounts, goals)
assert.equal(alloc[0].allocated, 550000n)
assert.equal(alloc[0].free, -50000n)
assert.equal(alloc[1].free, null)

const spending = [{ month: '2026-08', amount_minor: '0' }, { month: '2026-09', amount_minor: '1000000' }, { month: '2026-10', amount_minor: '1200000' },
  { month: '2026-11', amount_minor: '1100001' }, { month: '2026-12', amount_minor: '50000' }]
const plan = savingsPlan(3000000n, spending, 200000n, [goalProgress(goal, contributions, '2026-12-03'), goalProgress({ ...goal, status: 'closed' }, [], '2026-12-03')], '2026-12-03')
assert.deepEqual(plan.spendingMonths, ['2026-09', '2026-10', '2026-11'])
assert.equal(plan.spending, 1100001n)
assert.equal(plan.capacity, 1699999n)
assert.equal(plan.required, 150000n)
assert.equal(plan.left, 1549999n)
assert.equal(savingsPlan(null, spending, 0n, [], '2026-12-03').capacity, null)
assert.equal(plan.partial, false)
const early = savingsPlan(1000n, [{ month: '2026-11', amount_minor: '0' }, { month: '2026-12', amount_minor: '5' }], 0n, [], '2026-12-03')
assert.equal(early.spending, 5n)
assert.equal(early.partial, true)
assert.deepEqual(early.spendingMonths, ['2026-12'])
assert.equal(savingsPlan(1n, [{ month: '2026-12', amount_minor: '0' }], 0n, [], '2026-12-03').spending, null)

const input = { name: '여행', target_minor: '1000000', target_date: '2027-01-01', account_id: 'bank', initial_minor: '' }
assert.equal(validateGoal(input, '2026-12-03'), null)
assert.match(validateGoal({ ...input, name: ' ' }, '2026-12-03'), /이름/)
assert.match(validateGoal({ ...input, target_minor: '0' }, '2026-12-03'), /목표 금액/)
assert.match(validateGoal({ ...input, target_date: '2026-12-02' }, '2026-12-03'), /목표일/)
assert.equal(validateGoal({ ...input, target_date: '2026-12-02' }, '2026-12-03', true), null)
assert.match(validateGoal({ ...input, account_id: '' }, '2026-12-03'), /계좌/)
assert.match(validateGoal({ ...input, initial_minor: '-1' }, '2026-12-03'), /모은 금액/)
console.log('goals math ok')
