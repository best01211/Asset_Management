// Income receipts and recurring incomes: monthly totals, the recent average, and what is still expected.
// Amounts are KRW bigint (strings on the wire). Days are Seoul calendar days (YYYY-MM-DD), months YYYY-MM.

/** `investment_only`: the catalog's 배당금, kept for the investment screen so a dividend is never counted twice. */
export type IncomeCategory = { id: string; name: string; group: string; investment_only?: boolean }
export type IncomeAccount = { id: string; name: string }
export type IncomeRecord = {
  id: string; category_id: string; account_id: string; amount_minor: string; received_at: string
  payer: string; memo: string; recurring_id: string | null; recurring_month: string | null
  reversed: boolean; reversal_reason: string | null
  /** Set on a dividend read from the investment book: shown and counted here, managed on the investment screen. */
  investment?: { account: string; name: string }
}
export type RecurringIncome = {
  id: string; name: string; category_id: string; account_id: string; amount_minor: string
  day_of_month: number; starts_on: string; active: boolean; version: number
}
export type IncomeMonth = { month: string; amount: bigint; count: number }

export const dividendCategoryId = 'investment-dividend'

const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1
export function addMonths(month: string, offset: number) {
  const index = monthIndex(month) + offset
  return Math.floor(index / 12) + '-' + String(index % 12 + 1).padStart(2, '0')
}
export function lastDay(month: string) {
  return new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()
}
const seoulFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' })
export const seoulDay = (at: string) => seoulFormat.format(new Date(at))

/** The day a recurring income is expected in `month`; a 31st falls on the month's last day. */
export function dueDate(plan: Pick<RecurringIncome, 'day_of_month'>, month: string) {
  return month + '-' + String(Math.min(plan.day_of_month, lastDay(month))).padStart(2, '0')
}

/** Net receipts per month (reversed receipts excluded) for `count` months ending with `end`. */
export function monthlyIncome(records: IncomeRecord[], end: string, count: number): IncomeMonth[] {
  return Array.from({ length: count }, (_, i) => {
    const month = addMonths(end, i - count + 1)
    const mine = records.filter((r) => !r.reversed && seoulDay(r.received_at).startsWith(month))
    return { month, amount: mine.reduce((sum, r) => sum + BigInt(r.amount_minor), 0n), count: mine.length }
  })
}

/**
 * Average monthly income over the last three finished months, counted from the first month with a receipt
 * (a quiet month after that counts as 0). Null until one month with a receipt has finished.
 */
export function averageIncome(records: IncomeRecord[], today: string): { average: bigint | null; months: string[] } {
  const current = today.slice(0, 7)
  const months = monthlyIncome(records, addMonths(current, -1), 12)
  const first = months.findIndex((m) => m.count > 0)
  if (first < 0) return { average: null, months: [] }
  const used = months.slice(first).slice(-3)
  return { average: used.reduce((sum, m) => sum + m.amount, 0n) / BigInt(used.length), months: used.map((m) => m.month) }
}

export type RecurringState = 'received' | 'overdue' | 'today' | 'upcoming'
export type RecurringRow = { plan: RecurringIncome; due: string; record: IncomeRecord | null; state: RecurringState }
/** Active recurring incomes due in `month`, with the receipt recorded against that month if any. */
export function recurringStatus(plans: RecurringIncome[], records: IncomeRecord[], month: string, today: string): RecurringRow[] {
  return plans.filter((p) => p.active && p.starts_on.slice(0, 7) <= month).map((plan) => {
    const due = dueDate(plan, month)
    const record = records.find((r) => !r.reversed && r.recurring_id === plan.id && r.recurring_month === month) ?? null
    const state: RecurringState = record ? 'received' : due < today ? 'overdue' : due === today ? 'today' : 'upcoming'
    return { plan, due, record, state }
  }).sort((a, b) => a.due.localeCompare(b.due) || a.plan.name.localeCompare(b.plan.name, 'ko'))
}

export type ExpectedIncome = { month: string; label: string; amount: bigint; detail: string }
/** Recurring incomes still to come over `months` months from `from`; this month's received ones are left out. */
export function expectedIncome(plans: RecurringIncome[], records: IncomeRecord[], from: string, months: number, today: string): ExpectedIncome[] {
  return Array.from({ length: months }, (_, i) => addMonths(from, i)).flatMap((month) =>
    recurringStatus(plans, records, month, today).filter((row) => row.state !== 'received').map((row) => ({
      month, label: row.plan.name, amount: BigInt(row.plan.amount_minor),
      detail: Number(row.due.slice(8)) + '일 입금 예정' + (row.state === 'overdue' ? ' · 입금 확인 필요' : ''),
    })))
}

export const stateLabels: Record<RecurringState, string> = { received: '입금 완료', overdue: '입금 확인 필요', today: '오늘 입금 예정', upcoming: '입금 예정' }

export type IncomeInput = { category_id: string; account_id: string; amount_minor: string; received_on: string; payer: string; memo: string }
export function validateIncome(input: IncomeInput, today: string): string | null {
  if (!input.category_id) return '수입 분류를 선택해 주세요.'
  if (!input.account_id) return '입금 계좌를 선택해 주세요.'
  if (!/^[1-9]\d{0,15}$/.test(input.amount_minor)) return '금액을 1원 이상으로 입력해 주세요.'
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.received_on) || input.received_on > today || input.received_on < '1900-01-01') return '입금일은 오늘까지 입력할 수 있습니다.'
  if (input.payer.trim().length > 100) return '입금처는 100자까지 입력할 수 있습니다.'
  if (input.memo.trim().length > 200) return '메모는 200자까지 입력할 수 있습니다.'
  return null
}

export type RecurringInput = { name: string; category_id: string; account_id: string; amount_minor: string; day_of_month: string; starts_on: string }
export function validateRecurring(input: RecurringInput): string | null {
  if (!input.name.trim() || input.name.trim().length > 100) return '이름을 1~100자로 입력해 주세요.'
  if (!input.category_id) return '수입 분류를 선택해 주세요.'
  if (!input.account_id) return '입금 계좌를 선택해 주세요.'
  if (!/^[1-9]\d{0,15}$/.test(input.amount_minor)) return '금액을 1원 이상으로 입력해 주세요.'
  const day = Number(input.day_of_month)
  if (!Number.isInteger(day) || day < 1 || day > 31) return '입금일은 1~31일입니다.'
  if (!/^\d{4}-\d{2}$/.test(input.starts_on)) return '시작 월을 선택해 주세요.'
  return null
}

/** Income categories of the sample ledger, mirroring part of the connected catalog. */
export const demoIncomeCategories: IncomeCategory[] = [
  { id: 'salary', name: '급여', group: '근로·사업 소득' },
  { id: 'bonus', name: '상여금', group: '근로·사업 소득' },
  { id: 'side', name: '사업·프리랜서 소득', group: '근로·사업 소득' },
  { id: 'interest', name: '이자', group: '금융·투자 수익' },
  { id: 'used', name: '중고 거래 수입', group: '기타 수입' },
  { id: 'other-income', name: '기타 수입', group: '기타 수입' },
]

/** Receipts of one month grouped by category, as the closing snapshot lists them. */
export function incomeBuckets(records: IncomeRecord[], categories: IncomeCategory[], month: string) {
  const groups = new Map<string, { id: string; name: string; amount: bigint; count: number }>()
  for (const r of records.filter((x) => !x.reversed && seoulDay(x.received_at).startsWith(month))) {
    const group = groups.get(r.category_id) ?? { id: r.category_id, name: categories.find((c) => c.id === r.category_id)?.name ?? '수입', amount: 0n, count: 0 }
    group.amount += BigInt(r.amount_minor); group.count++
    groups.set(r.category_id, group)
  }
  return [...groups.values()].sort((a, b) => a.id.localeCompare(b.id)).map((g) => ({ id: g.id, name: g.name, amount_minor: g.amount.toString(), count: g.count }))
}
