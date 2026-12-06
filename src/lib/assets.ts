// Assets, debts and the cash already committed for coming months. Money is BigInt KRW; schedules are estimates.

export type LoanMethod = 'equal_payment' | 'equal_principal' | 'bullet'
export const methodLabels: Record<LoanMethod, string> = {
  equal_payment: '원리금 균등', equal_principal: '원금 균등', bullet: '만기 일시',
}

export type Loan = {
  id: string
  account_id: string
  name: string
  lender: string
  original_principal_minor: string
  annual_rate: string
  method: LoanMethod
  start_date: string
  term_months: number
  payment_day: number
  repayment_account_id: string
  interest_category_id: string
  opening_minor: string
  opening_at: string
  balance_minor: string | null
  /** Conditions saved apart from the loan (absent = none): interest-only months, prepayment fee, rate changes. */
  grace_months?: number
  prepayment_fee_rate?: string
  prepayment_fee_months?: number
  rate_changes?: RateChange[]
  conditions_version?: number
}
/** From `effective_on` on, the loan charges `annual_rate` (percent). */
export type RateChange = { effective_on: string; annual_rate: string }
export type LoanPayment = {
  id: string
  loan_id: string
  paid_at: string
  installment: number | null
  from_account_id: string
  principal_minor: string
  interest_minor: string
}
export type Installment = { number: number; due: string; principal: bigint; interest: bigint; total: bigint; balance: bigint; overdue: boolean }
export type BalanceRow = { id: string; name: string; kind: 'asset' | 'liability'; balance_minor: string | null; loan?: boolean }

const pad = (n: number) => String(n).padStart(2, '0')
export const lastDay = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()
export function addMonths(month: string, offset: number) {
  const index = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + offset
  return Math.floor(index / 12) + '-' + pad(index % 12 + 1)
}
/** Due date of installment `n` (1-based): n months after the start month, on the payment day or the month's last day. */
export function dueDate(loan: Pick<Loan, 'start_date' | 'payment_day'>, n: number) {
  const month = addMonths(loan.start_date.slice(0, 7), n)
  return month + '-' + pad(Math.min(loan.payment_day, lastDay(month)))
}
export const seoulDay = (at: string) => new Date(Date.parse(at) + 9 * 3600000).toISOString().slice(0, 10)

// Rates are percent with up to four decimals, kept as integers of 1e-4 %.
export function rateUnits(rate: string) {
  const m = /^(\d{1,3})(?:\.(\d{1,4}))?$/.exec(rate.trim())
  if (!m) return null
  const units = BigInt(m[1]) * 10000n + BigInt((m[2] ?? '').padEnd(4, '0'))
  return units <= 1000000n ? units : null
}
const MONTHLY = 12n * 100n * 10000n
/** One month of interest on a balance, with won fractions cut off as banks do. */
export const monthInterest = (balance: bigint, units: bigint) => balance * units / MONTHLY

const SCALE = 10n ** 18n
/** Level payment for `n` months: B·r / (1 − (1+r)^−n), rounded to the nearest won. */
export function levelPayment(balance: bigint, units: bigint, n: number) {
  if (n <= 0) return balance
  if (units === 0n) return (balance + BigInt(n) - 1n) / BigInt(n)
  const r = units * SCALE / MONTHLY
  let growth = SCALE
  for (let i = 0; i < n; i++) growth = growth * (SCALE + r) / SCALE
  const numerator = balance * r * growth
  const denominator = (growth - SCALE) * SCALE
  return (numerator + denominator / 2n) / denominator
}

/** First unpaid installment: after the last numbered repayment and after the latest balance or repayment date. */
export function nextInstallment(loan: Loan, payments: LoanPayment[]) {
  const mine = payments.filter((p) => p.loan_id === loan.id)
  const numbered = Math.max(0, ...mine.map((p) => p.installment ?? 0)) + 1
  const from = [seoulDay(loan.opening_at), ...mine.map((p) => seoulDay(p.paid_at))].sort().at(-1)!
  let dated = loan.term_months + 1
  for (let n = 1; n <= loan.term_months; n++) if (dueDate(loan, n) > from) { dated = n; break }
  return Math.max(numbered, dated)
}

/** The annual rate charged for the period ending on `due`: the latest change on or before that day, else the loan's rate. */
export function rateOn(loan: Pick<Loan, 'annual_rate' | 'rate_changes'>, due: string) {
  const change = (loan.rate_changes ?? []).filter((c) => c.effective_on <= due).sort((a, b) => a.effective_on.localeCompare(b.effective_on)).at(-1)
  return change?.annual_rate ?? loan.annual_rate
}

/**
 * Remaining schedule from the current balance. Past due dates that are still unpaid are flagged as overdue.
 * Grace months pay interest only; repayment then spreads over the months left. A rate change re-levels the payment
 * from the balance at that point, as banks do on a reset.
 */
export function schedule(loan: Loan, payments: LoanPayment[], today: string): Installment[] {
  let balance = BigInt(loan.balance_minor ?? loan.opening_minor)
  if (rateUnits(loan.annual_rate) === null || balance <= 0n) return []
  const grace = loan.grace_months ?? 0
  const first = nextInstallment(loan, payments)
  const left = loan.term_months - first + 1
  const rows: Installment[] = []
  // A loan past its term is shown as one overdue repayment of the rest.
  const count = Math.max(left, 1)
  let level = 0n, even = 0n, levelRate: bigint | null = null
  for (let i = 0; i < count; i++) {
    const number = Math.min(first + i, loan.term_months)
    const due = dueDate(loan, number)
    const units = rateUnits(rateOn(loan, due)) ?? 0n
    const interest = monthInterest(balance, units)
    const last = i === count - 1
    const amortizing = loan.term_months - Math.max(number, grace + 1) + 1
    if (number > grace && levelRate !== units) {
      // First repaying month, or the rate changed: set the payment for the months that remain.
      if (loan.method === 'equal_payment') level = levelPayment(balance, units, amortizing)
      if (loan.method === 'equal_principal' && levelRate === null) even = balance / BigInt(amortizing)
      levelRate = units
    }
    let principal = last ? balance
      : number <= grace ? 0n
        : loan.method === 'equal_payment' ? level - interest
          : loan.method === 'equal_principal' ? even : 0n
    if (principal < 0n) principal = 0n
    if (principal > balance) principal = balance
    balance -= principal
    rows.push({ number, due, principal, interest, total: principal + interest, balance, overdue: due < today })
  }
  return rows
}

const dayNumber = (day: string) => Date.parse(day + 'T00:00:00Z') / 86400000
/**
 * Prepayment fee estimate, the common Korean sliding formula:
 * prepaid × fee rate × (days left in the fee period ÷ days of the fee period). The period runs `prepayment_fee_months`
 * from the start date; after it the fee is 0. Won fractions are cut off.
 */
export function prepaymentFee(loan: Pick<Loan, 'start_date' | 'prepayment_fee_rate' | 'prepayment_fee_months'>, prepaid: bigint, on: string) {
  const units = rateUnits(loan.prepayment_fee_rate ?? '0') ?? 0n
  const months = loan.prepayment_fee_months ?? 0
  if (!units || !months || prepaid <= 0n) return { fee: 0n, until: null as string | null }
  const endMonth = addMonths(loan.start_date.slice(0, 7), months)
  const until = endMonth + '-' + pad(Math.min(Number(loan.start_date.slice(8)), lastDay(endMonth)))
  const total = BigInt(Math.round(dayNumber(until) - dayNumber(loan.start_date)))
  const left = BigInt(Math.max(0, Math.round(dayNumber(until) - dayNumber(on))))
  if (left === 0n || total <= 0n) return { fee: 0n, until }
  return { fee: prepaid * units * left / (100n * 10000n * total), until }
}

/** Principal paid beyond the scheduled principal of the installment it settles (all of it when not tied to one). */
export function prepaidPrincipal(rows: Installment[], installment: number | null, principal: bigint) {
  const scheduled = installment === null ? 0n : rows.find((row) => row.number === installment)?.principal ?? 0n
  return principal > scheduled ? principal - scheduled : 0n
}

export function loanSummary(loan: Loan, payments: LoanPayment[], today: string) {
  const rows = schedule(loan, payments, today)
  const original = BigInt(loan.original_principal_minor)
  const balance = BigInt(loan.balance_minor ?? loan.opening_minor)
  const mine = payments.filter((p) => p.loan_id === loan.id)
  return {
    rows,
    balance,
    repaid: original - balance,
    progress: original > 0n ? Number((original - balance) * 1000n / original) / 10 : 0,
    next: rows[0] ?? null,
    payoff: rows.at(-1)?.due ?? null,
    remainingInterest: rows.reduce((sum, row) => sum + row.interest, 0n),
    paidInterest: mine.reduce((sum, p) => sum + BigInt(p.interest_minor), 0n),
    paidPrincipal: mine.reduce((sum, p) => sum + BigInt(p.principal_minor), 0n),
  }
}

export type NetWorth = {
  cash: bigint; investments: bigint | null; cards: bigint; loans: bigint
  assets: bigint; liabilities: bigint; net: bigint; unknown: string[]
}
/** Known balances only; accounts without a starting balance are listed instead of guessed. */
export function netWorth(accounts: BalanceRow[], investments: bigint | null): NetWorth {
  let cash = 0n, cards = 0n, loans = 0n
  const unknown: string[] = []
  for (const account of accounts) {
    if (account.balance_minor === null) { unknown.push(account.name); continue }
    const amount = BigInt(account.balance_minor)
    if (account.kind === 'asset') cash += amount
    else if (account.loan) loans += amount
    else cards += amount
  }
  if (investments === null) unknown.push('투자 평가액')
  const assets = cash + (investments ?? 0n), liabilities = cards + loans
  return { cash, investments, cards, loans, assets, liabilities, net: assets - liabilities, unknown }
}

export type FlowItem = { month: string; source: 'loan' | 'installment' | 'recurring' | 'income'; label: string; amount: bigint; detail?: string }
export type FlowMonth = { month: string; income: bigint; loan: bigint; installment: bigint; recurring: bigint; total: bigint; net: bigint; items: FlowItem[] }
/** Group expected recurring income and committed outflows by month; `total` is outflows only, `net` is income minus them. */
export function cashFlow(items: FlowItem[], from: string, months: number): FlowMonth[] {
  return Array.from({ length: months }, (_, i) => {
    const month = addMonths(from, i)
    const mine = items.filter((item) => item.month === month)
    const sum = (source: FlowItem['source']) => mine.filter((item) => item.source === source).reduce((n, item) => n + item.amount, 0n)
    const income = sum('income'), loan = sum('loan'), installment = sum('installment'), recurring = sum('recurring')
    const total = loan + installment + recurring
    return { month, income, loan, installment, recurring, total, net: income - total, items: mine }
  })
}
export function loanFlows(loans: Loan[], payments: LoanPayment[], today: string): FlowItem[] {
  return loans.flatMap((loan) => schedule(loan, payments, today).map((row) => ({
    month: (row.overdue ? today : row.due).slice(0, 7), source: 'loan' as const, label: loan.name, amount: row.total,
    detail: row.number + '회차 · 원금 ' + won(row.principal) + ' · 이자 ' + won(row.interest) + (row.overdue ? ' · 납부 확인 필요' : ''),
  })))
}

export type LoanInput = {
  name: string; lender: string; original_principal_minor: string; balance_minor: string; balance_at: string
  annual_rate: string; method: LoanMethod; start_date: string; term_months: string; payment_day: string
  repayment_account_id: string; interest_category_id: string
}
export function validateLoan(input: LoanInput, today: string): string | null {
  const amount = /^[1-9]\d{0,15}$/
  if (!input.name.trim() || input.name.trim().length > 100) return '대출 이름을 1~100자로 입력해 주세요.'
  if (!amount.test(input.original_principal_minor)) return '대출 원금을 1원 이상으로 입력해 주세요.'
  if (!amount.test(input.balance_minor)) return '현재 남은 원금을 1원 이상으로 입력해 주세요.'
  if (BigInt(input.balance_minor) > BigInt(input.original_principal_minor)) return '남은 원금은 대출 원금보다 클 수 없습니다.'
  if (rateUnits(input.annual_rate) === null) return '연 금리를 0~100% 사이, 소수점 넷째 자리까지 입력해 주세요.'
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.start_date)) return '대출 시작일을 선택해 주세요.'
  const term = Number(input.term_months), day = Number(input.payment_day)
  if (!Number.isInteger(term) || term < 1 || term > 600) return '상환 기간은 1~600개월입니다.'
  if (!Number.isInteger(day) || day < 1 || day > 31) return '상환일은 1~31일입니다.'
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.balance_at) || input.balance_at < input.start_date || input.balance_at > today)
    return '남은 원금 기준일은 대출 시작일과 오늘 사이여야 합니다.'
  if (!input.repayment_account_id) return '상환 계좌를 선택해 주세요.'
  if (!input.interest_category_id) return '이자 카테고리를 선택해 주세요.'
  return null
}

export const won = (n: bigint) => (n < 0n ? '-' : '') + (n < 0n ? -n : n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '원'
