import assert from 'node:assert/strict'
import { missingGuess } from '../src/lib/account-activity.ts'

const check = (extra) => ({ difference_minor: '-18140', account_kind: 'asset', observed_at: '2026-12-16T00:00:30Z',
  first_difference_at: '2026-12-15T06:08:00Z', ...extra })

// A lower bank balance on an account is a missing withdrawal, at the minute before the first differing notification.
assert.deepEqual(missingGuess(check()), { direction: 'expense', amount: '18140', at: '2026-12-15T15:07', first: '2026-12-15T06:08:00Z' })
// A higher one is a missing deposit.
assert.equal(missingGuess(check({ difference_minor: '5000' })).direction, 'income')
assert.equal(missingGuess(check({ difference_minor: '5000' })).amount, '5000')
// On a liability a higher reported balance is more debt: a missing payment.
assert.equal(missingGuess(check({ difference_minor: '5000', account_kind: 'liability' })).direction, 'expense')
// Before the comparison knew where the difference started, it falls back to the latest notification; seconds drop.
assert.equal(missingGuess(check({ first_difference_at: undefined })).at, '2026-12-16T08:59')
assert.equal(missingGuess(check({ first_difference_at: null, account_kind: undefined })).direction, 'expense')
// Amounts past the safe integer range stay exact.
assert.equal(missingGuess(check({ difference_minor: '-90071992547409930' })).amount, '90071992547409930')
console.log('balance reconcile tests passed')
