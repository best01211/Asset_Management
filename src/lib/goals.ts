// Savings goals: progress, the monthly amount a goal needs, projected completion and the monthly savings plan.
// Amounts are KRW bigint. Dates are Seoul calendar days (YYYY-MM-DD) and months (YYYY-MM).

export type GoalStatus = 'active' | 'achieved' | 'closed'
export type Goal = {
  id: string; name: string; target_minor: string; target_date: string | null; account_id: string
  status: GoalStatus; version: number; created_on: string; saved_minor: string
}
/** `transfer_account_id` is the other account of the ledger transfer posted with it: the source when saving, the destination when withdrawing. */
export type Contribution = {
  id: string; goal_id: string; amount_minor: string; contributed_on: string; note: string
  transfer_id?: string | null; transfer_account_id?: string | null
}
export type SavingsAccount = { id: string; name: string; balance_minor: string | null }
export type SpendingMonth = { month: string; amount_minor: string }

export const statusLabels: Record<GoalStatus, string> = { active: '진행 중', achieved: '달성', closed: '종료' }

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b
const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1
export function addMonths(month: string, offset: number) {
  const index = monthIndex(month) + offset
  return Math.floor(index / 12) + '-' + String(index % 12 + 1).padStart(2, '0')
}

/** Monthly deposits still possible before the target day, counting this month; at least 1. */
export function monthsLeft(today: string, target: string) {
  const months = monthIndex(target.slice(0, 7)) - monthIndex(today.slice(0, 7)) + (target.slice(8) >= today.slice(8) ? 1 : 0)
  return Math.max(1, months)
}

/** Net contributions per month for `count` months ending with the month of `today`. */
export function monthlyContributions(contributions: Contribution[], today: string, count: number, goalId?: string) {
  const end = today.slice(0, 7)
  return Array.from({ length: count }, (_, i) => addMonths(end, i - count + 1)).map((month) => ({
    month,
    amount: contributions.filter((c) => (!goalId || c.goal_id === goalId) && c.contributed_on.startsWith(month))
      .reduce((sum, c) => sum + BigInt(c.amount_minor), 0n),
  }))
}

export type GoalProgress = {
  saved: bigint; target: bigint; remaining: bigint; percent: number
  required: bigint | null; months: number | null; pace: bigint | null
  projected: string | null; state: 'achieved' | 'on_track' | 'behind' | 'no_pace' | 'closed'
}

/**
 * `required` is what each remaining month needs to reach the target on time.
 * `pace` is the average net contribution of the last three months after the creation day; `projected` the month it reaches the target.
 */
export function goalProgress(goal: Goal, contributions: Contribution[], today: string): GoalProgress {
  const saved = BigInt(goal.saved_minor), target = BigInt(goal.target_minor)
  const remaining = saved >= target ? 0n : target - saved
  const percent = Number(saved * 1000n / target) / 10
  const months = goal.target_date ? monthsLeft(today, goal.target_date) : null
  const required = months === null || remaining === 0n ? (remaining === 0n ? 0n : null) : ceilDiv(remaining, BigInt(months))
  // Money already saved when the goal was created is not a pace; average over the months since then (up to three).
  const span = Math.max(1, Math.min(3, monthIndex(today.slice(0, 7)) - monthIndex(goal.created_on.slice(0, 7)) + 1))
  const recent = monthlyContributions(contributions.filter((c) => c.contributed_on > goal.created_on), today, span, goal.id)
  const total = recent.reduce((sum, m) => sum + m.amount, 0n)
  const pace = total > 0n ? total / BigInt(span) : null
  const projected = remaining === 0n ? today.slice(0, 7)
    : pace && pace > 0n ? addMonths(today.slice(0, 7), Number(ceilDiv(remaining, pace)) - 1) : null
  const state = goal.status === 'closed' ? 'closed'
    : remaining === 0n || goal.status === 'achieved' ? 'achieved'
    : projected === null ? 'no_pace'
    : goal.target_date && projected > goal.target_date.slice(0, 7) ? 'behind' : 'on_track'
  return { saved, target, remaining, percent: Math.min(percent, 100), required, months, pace, projected, state }
}

export const stateLabels: Record<GoalProgress['state'], string> = {
  achieved: '목표 달성', on_track: '예정대로 진행', behind: '목표일보다 늦음', no_pace: '최근 3개월 저축 없음', closed: '종료됨',
}

/** Money each savings account holds versus what open goals have earmarked from it. */
export function allocations(accounts: SavingsAccount[], goals: Goal[]) {
  return accounts.map((account) => {
    const allocated = goals.filter((g) => g.account_id === account.id && g.status !== 'closed')
      .reduce((sum, g) => sum + BigInt(g.saved_minor), 0n)
    const balance = account.balance_minor === null ? null : BigInt(account.balance_minor)
    return { ...account, balance, allocated, free: balance === null ? null : balance - allocated }
  })
}

export type Plan = {
  income: bigint | null
  spending: bigint | null
  spendingMonths: string[]
  partial: boolean
  loanPrincipal: bigint
  capacity: bigint | null
  required: bigint
  left: bigint | null
}

/**
 * Monthly savings capacity = expected income − average ledger spending of the last three complete months
 * (months with recorded spending only; this month so far when none has finished) − loan principal due next month. Spending already includes paid recurring
 * payments, card purchases and loan interest, so those are not subtracted again.
 */
export function savingsPlan(income: bigint | null, spending: SpendingMonth[], loanPrincipal: bigint,
  progress: GoalProgress[], today: string): Plan {
  const current = today.slice(0, 7)
  const finished = spending.filter((m) => m.month < current && BigInt(m.amount_minor) !== 0n).slice(-3)
  // A ledger that started this month has no finished month yet: use this month so far, marked as partial.
  const partial = !finished.length
  const complete = partial ? spending.filter((m) => m.month === current && BigInt(m.amount_minor) !== 0n) : finished
  const average = complete.length
    ? ceilDiv(complete.reduce((sum, m) => sum + BigInt(m.amount_minor), 0n), BigInt(complete.length)) : null
  const required = progress.reduce((sum, p) => sum + (p.state === 'closed' || p.state === 'achieved' ? 0n : p.required ?? 0n), 0n)
  const capacity = income === null || average === null ? null : income - average - loanPrincipal
  return {
    income, spending: average, spendingMonths: complete.map((m) => m.month), partial: partial && complete.length > 0, loanPrincipal,
    capacity, required, left: capacity === null ? null : capacity - required,
  }
}

export type GoalInput = { name: string; target_minor: string; target_date: string; account_id: string; initial_minor: string }
export function validateGoal(input: GoalInput, today: string, editing = false): string | null {
  const amount = /^[1-9]\d{0,15}$/
  if (!input.name.trim() || input.name.trim().length > 100) return '목표 이름을 1~100자로 입력해 주세요.'
  if (!amount.test(input.target_minor)) return '목표 금액을 1원 이상으로 입력해 주세요.'
  if (input.target_date && (!/^\d{4}-\d{2}-\d{2}$/.test(input.target_date) || (!editing && input.target_date < today)))
    return '목표일은 오늘 이후로 입력해 주세요.'
  if (!input.account_id) return '저축 계좌를 선택해 주세요.'
  if (!editing && input.initial_minor && !/^(0|[1-9]\d{0,15})$/.test(input.initial_minor)) return '이미 모은 금액을 0원 이상으로 입력해 주세요.'
  return null
}
