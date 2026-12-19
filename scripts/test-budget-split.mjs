import assert from 'node:assert/strict'
import { budgetSplit } from '../src/lib/budget-split.ts'

const amounts = (split) => Object.fromEntries(split.parts.map((part) => [part.key, part.amount]))
const total = (split) => split.parts.reduce((sum, part) => sum + part.amount, 0n)
const widths = (split) => split.parts.reduce((sum, part) => sum + part.width, 0)

// The browser sample month: 720,000 target, 328,234 spent of which 54,334 are installment bills, 164,800 to come.
const sample = budgetSplit(720000n, 328234n, 54334n, 164800n)
assert.deepEqual(amounts(sample), { installment: 54334n, paid: 273900n, scheduled: 164800n, available: 226966n })
assert.equal(total(sample), 720000n)
assert.ok(Math.abs(widths(sample) - 100) < 0.05)

// Over the target the four parts still add up to it, the available part is negative and gets no width, and the bar
// is filled by the spending.
const over = budgetSplit(1500000n, 1410000n, 320000n, 190000n)
assert.deepEqual(amounts(over), { installment: 320000n, paid: 1090000n, scheduled: 190000n, available: -100000n })
assert.equal(total(over), 1500000n)
assert.equal(over.parts.find((part) => part.key === 'available').width, 0)
assert.ok(Math.abs(widths(over) - 100) < 0.05)

// Refunds can make the rest of the spending negative; it gets no width and the sum still holds.
const refunds = budgetSplit(500000n, 20000n, 30000n, 0n)
assert.equal(amounts(refunds).paid, -10000n)
assert.equal(total(refunds), 500000n)
assert.equal(refunds.parts.find((part) => part.key === 'paid').width, 0)

// Before the installment field exists the whole spending is shown as paid and the installment part is unknown.
const unknown = budgetSplit(720000n, 328234n, null, 164800n)
assert.equal(unknown.parts[0].known, false)
assert.equal(amounts(unknown).paid, 328234n)
assert.equal(total(unknown), 720000n)

// A zero target draws nothing.
assert.equal(widths(budgetSplit(0n, 0n, 0n, 0n)), 0)

console.log('budget split: 5 cases passed')
