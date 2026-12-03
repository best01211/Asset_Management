import assert from 'node:assert/strict'
import { addMonths, cashFlow, dueDate, levelPayment, loanFlows, loanSummary, monthInterest, netWorth, nextInstallment, rateUnits, schedule, validateLoan, won } from '../src/lib/assets.ts'

const loan = {
  id: 'L', account_id: 'A', name: '신용대출', lender: '은행', original_principal_minor: '12000000', annual_rate: '4.5',
  method: 'equal_payment', start_date: '2024-01-31', term_months: 24, payment_day: 31, repayment_account_id: 'bank',
  interest_category_id: 'c', opening_minor: '10000000', opening_at: '2024-01-31T15:00:00Z', balance_minor: '10000000',
}

// Rates, dates and month arithmetic.
assert.equal(rateUnits('4.5'), 45000n)
assert.equal(rateUnits('0'), 0n)
assert.equal(rateUnits('100.0001'), null)
assert.equal(rateUnits('4.12345'), null)
assert.equal(addMonths('2024-11', 3), '2025-02')
assert.equal(addMonths('2024-01', -1), '2023-12')
assert.equal(dueDate(loan, 1), '2024-02-29')
assert.equal(dueDate(loan, 2), '2024-03-31')
assert.equal(monthInterest(10000000n, 45000n), 37500n)
assert.equal(monthInterest(9999999n, 45000n), 37499n)

// Level payment matches the annuity formula to the won.
const level = levelPayment(10000000n, 45000n, 24)
const exact = 10000000 * 0.00375 / (1 - Math.pow(1.00375, -24))
assert.ok(Math.abs(Number(level) - exact) <= 1, String(level))
assert.equal(levelPayment(1200n, 0n, 12), 100n)
assert.equal(levelPayment(1201n, 0n, 12), 101n)

// The balance is as of 2024-02-01 (KST), so the first open installment is due 2024-02-29.
assert.equal(nextInstallment(loan, []), 1)
const rows = schedule(loan, [], '2024-02-01')
assert.equal(rows.length, 24)
assert.equal(rows[0].interest, 37500n)
assert.equal(rows[0].total, level)
assert.equal(rows.reduce((n, r) => n + r.principal, 0n), 10000000n)
assert.equal(rows.at(-1).balance, 0n)
assert.ok(rows.slice(0, -1).every((r) => r.total === level))
assert.ok(!rows[0].overdue)
assert.ok(schedule(loan, [], '2024-03-01')[0].overdue)

// Recorded repayments move the schedule: numbered ones by number, unnumbered ones by date.
const paid = [{ id: 'p', loan_id: 'L', paid_at: '2024-02-29T01:00:00Z', installment: 1, from_account_id: 'bank', principal_minor: '398987', interest_minor: '37500' }]
assert.equal(nextInstallment(loan, paid), 2)
assert.equal(nextInstallment(loan, [{ ...paid[0], installment: null }]), 2)
assert.equal(nextInstallment(loan, [{ ...paid[0], installment: 5 }]), 6)
const after = schedule({ ...loan, balance_minor: '9601013' }, paid, '2024-03-01')
assert.equal(after.length, 23)
assert.equal(after[0].number, 2)
assert.equal(after[0].interest, monthInterest(9601013n, 45000n))

// Equal principal and bullet.
const evenRows = schedule({ ...loan, method: 'equal_principal', balance_minor: '1000003', term_months: 3, opening_at: '2024-01-15T00:00:00Z' }, [], '2024-01-15')
assert.deepEqual(evenRows.map((r) => r.principal), [333334n, 333334n, 333335n])
assert.equal(evenRows.reduce((n, r) => n + r.principal, 0n), 1000003n)
assert.ok(evenRows[0].interest > evenRows[2].interest)
const bullet = schedule({ ...loan, method: 'bullet', term_months: 3, opening_at: '2024-01-15T00:00:00Z' }, [], '2024-01-15')
assert.deepEqual(bullet.map((r) => r.principal), [0n, 0n, 10000000n])
assert.ok(bullet.every((r) => r.interest === 37500n))

// A loan past its term shows the rest as one overdue repayment.
const late = schedule({ ...loan, term_months: 1, opening_at: '2024-01-15T00:00:00Z' }, [], '2024-06-01')
assert.equal(late.length, 1)
assert.equal(late[0].principal, 10000000n)
assert.ok(late[0].overdue)
assert.deepEqual(schedule({ ...loan, balance_minor: '0' }, [], '2024-02-01'), [])

const summary = loanSummary(loan, paid, '2024-02-01')
assert.equal(summary.repaid, 2000000n)
assert.equal(summary.progress, 16.6)
assert.equal(summary.paidInterest, 37500n)
assert.equal(summary.payoff, rows.at(-1).due)

// Net worth separates cards from loans and lists unknown balances.
const worth = netWorth([
  { id: 'b', name: '통장', kind: 'asset', balance_minor: '3000000' },
  { id: 'c', name: '카드', kind: 'liability', balance_minor: '200000' },
  { id: 'L', name: '신용대출', kind: 'liability', balance_minor: '1000000', loan: true },
  { id: 'n', name: '새 통장', kind: 'asset', balance_minor: null },
], 500000n)
assert.deepEqual([worth.cash, worth.investments, worth.cards, worth.loans, worth.assets, worth.liabilities, worth.net],
  [3000000n, 500000n, 200000n, 1000000n, 3500000n, 1200000n, 2300000n])
assert.deepEqual(worth.unknown, ['새 통장'])
assert.deepEqual(netWorth([], null).unknown, ['투자 평가액'])

// Cash flow groups loans, installments and recurring payments by month; overdue repayments land in the current month.
const flows = cashFlow([
  ...loanFlows([loan], [], '2024-03-05'),
  { month: '2024-03', source: 'installment', label: '노트북', amount: 100000n },
  { month: '2024-04', source: 'recurring', label: '음악', amount: 10900n },
  { month: '2024-04', source: 'income', label: '월급', amount: 3000000n },
], '2024-03', 3)
assert.deepEqual(flows.map((f) => f.month), ['2024-03', '2024-04', '2024-05'])
assert.equal(flows[0].loan, level * 2n)
assert.equal(flows[0].installment, 100000n)
assert.equal(flows[1].recurring, 10900n)
assert.equal(flows[1].total, level + 10900n)
// Expected income is kept apart from outflows.
assert.equal(flows[1].income, 3000000n)
assert.equal(flows[1].net, 3000000n - level - 10900n)
assert.equal(flows[0].income, 0n)
assert.ok(flows[0].items.some((i) => i.detail.includes('납부 확인 필요')))

// Registration input.
const input = { name: '대출', lender: '', original_principal_minor: '1000', balance_minor: '900', balance_at: '2024-02-01', annual_rate: '3.25',
  method: 'equal_payment', start_date: '2024-01-01', term_months: '12', payment_day: '25', repayment_account_id: 'b', interest_category_id: 'c' }
assert.equal(validateLoan(input, '2024-03-01'), null)
assert.match(validateLoan({ ...input, balance_minor: '1001' }, '2024-03-01'), /클 수 없습니다/)
assert.match(validateLoan({ ...input, annual_rate: '3.123456' }, '2024-03-01'), /금리/)
assert.match(validateLoan({ ...input, balance_at: '2023-12-31' }, '2024-03-01'), /기준일/)
assert.match(validateLoan({ ...input, term_months: '601' }, '2024-03-01'), /600/)
assert.equal(won(-1234567n), '-1,234,567원')

console.log('assets math ok')
