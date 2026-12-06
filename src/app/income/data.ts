import { readDemoFinance, storageKey, today as seoulToday, type Finance } from '@/lib/local-finance'
import { dec, mul, scale, type Book } from '@/lib/investment-book'
import { readBook } from '../investments/portfolio-data'
import {
  demoIncomeCategories, dividendCategoryId, type IncomeAccount, type IncomeCategory, type IncomeInput, type IncomeRecord, type RecurringIncome, type RecurringInput,
} from '@/lib/income'

/** `dividends` are the investment book's dividends: counted in the totals here, recorded and corrected on the investment screen. */
export type IncomeData = {
  categories: IncomeCategory[]; accounts: IncomeAccount[]; records: IncomeRecord[]; recurring: RecurringIncome[]
  dividends: IncomeRecord[]; dividendError: string
}

/** Net dividends (after fee and tax, in won at the entry's rate) of the investment book, as read-only income rows. */
export function dividendRecords(book: Book): IncomeRecord[] {
  return book.events.filter((e) => e.kind === 'dividend' && !e.cancelled).map((e) => {
    const net = mul(dec(e.gross) - dec(e.fee) - dec(e.tax), e.rate ? dec(e.rate) : 0n)
    return {
      id: 'investment:' + e.id, category_id: dividendCategoryId, account_id: e.account, amount_minor: ((net + scale / 2n) / scale).toString(),
      received_at: e.at, payer: e.name || e.symbol || '증권 배당', memo: e.currency === 'KRW' ? '' : e.gross + ' ' + e.currency,
      recurring_id: null, recurring_month: null, reversed: false, reversal_reason: null,
      investment: { account: book.accounts.find((a) => a.id === e.account)?.name ?? '증권 계좌', name: e.name || e.symbol },
    }
  })
}

const errors: Record<string, string> = {
  UNAUTHORIZED: '연결된 사용자 세션이 필요합니다.',
  SUPABASE_NOT_CONFIGURED: 'Supabase 연결이 설정되지 않았습니다.',
  INCOME_REQUEST_CONFLICT: '같은 요청이 다른 내용으로 저장됐습니다. 화면을 새로고침하세요.',
  INCOME_ALREADY_RECEIVED: '이 달의 정기 수입은 이미 입금 기록이 있습니다.',
  INCOME_ALREADY_REVERSED: '이미 취소한 수입입니다.',
  RECURRING_INCOME_NAME_TAKEN: '같은 이름의 정기 수입이 이미 있습니다.',
  RECURRING_INCOME_VERSION_CONFLICT: '다른 화면에서 정기 수입이 바뀌었습니다. 새로고침 후 다시 저장하세요.',
  RECURRING_INCOME_NOT_FOUND: '정기 수입을 찾을 수 없습니다.',
  INCOME_NOT_FOUND: '수입 기록을 찾을 수 없습니다.',
  INCOME_ACCOUNT_INVALID: '입금 계좌는 사용 중인 원화 예금 계좌여야 합니다.',
  INCOME_CATEGORY_INVALID: '사용 중인 수입 분류를 선택해 주세요.',
  INCOME_CATEGORY_DIVIDEND: '증권 배당은 투자 화면에서 기록합니다. 수입 합계에는 자동으로 들어갑니다.',
  INVALID_INPUT: '입력값을 확인하세요.',
}
async function api(path: string, body?: unknown) {
  const res = await fetch(path,
    body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' })
  const value = await res.json()
  if (!res.ok) throw Error(errors[value.error] || '수입 요청을 처리하지 못했습니다. ' + value.error)
  return value
}

/** Receipts and recurring incomes for twelve months ending this month. Failures surface to the caller. */
export async function load(demo: boolean): Promise<IncomeData> {
  const dividends = readBook(demo).then((book) => ({ dividends: dividendRecords(book), dividendError: '' }),
    () => ({ dividends: [], dividendError: '투자 화면의 배당을 불러오지 못해 합계에서 빠졌습니다.' }))
  if (demo) {
    const f = readDemoFinance(localStorage)
    return {
      categories: demoIncomeCategories,
      accounts: f.accounts.filter((a) => a.kind === 'asset').map(({ id, name }) => ({ id, name })),
      records: [...(f.incomes ?? [])].sort((a, b) => b.received_at.localeCompare(a.received_at) || b.id.localeCompare(a.id)),
      recurring: f.recurringIncomes ?? [],
      ...await dividends,
    }
  }
  const [ws, extra] = await Promise.all([api('/api/income?month=' + seoulToday().slice(0, 7)), dividends])
  return { ...ws, ...extra }
}

async function locked(work: (f: Finance) => Partial<Finance> | void) {
  await navigator.locks.request(storageKey, async () => {
    const f = readDemoFinance(localStorage)
    const patch = work(f)
    if (patch) localStorage.setItem(storageKey, JSON.stringify({ ...f, ...patch }))
  })
}
const seoulNoon = (day: string) => new Date(day + 'T12:00:00+09:00').toISOString()

export type RecordTarget = { recurring_id: string; recurring_month: string } | null
export async function recordIncome(demo: boolean, input: IncomeInput, target: RecordTarget, request: string) {
  // A receipt dated today keeps the current time so it can never be in the future.
  const received_at = input.received_on === seoulToday() ? new Date().toISOString() : seoulNoon(input.received_on)
  const body = {
    request_id: request, category_id: input.category_id, account_id: input.account_id, amount_minor: input.amount_minor, received_at,
    payer: input.payer.trim(), memo: input.memo.trim(),
    recurring_id: target?.recurring_id ?? null, recurring_month: target ? target.recurring_month + '-01' : null,
  }
  if (!demo) return api('/api/income', { action: 'record', income: body })
  await locked((f) => {
    const incomes = f.incomes ?? []
    if (incomes.some((r) => r.id === request)) return
    if (target && incomes.some((r) => !r.reversed && r.recurring_id === target.recurring_id && r.recurring_month === target.recurring_month))
      throw Error(errors.INCOME_ALREADY_RECEIVED)
    return { incomes: [...incomes, { id: request, category_id: body.category_id, account_id: body.account_id, amount_minor: body.amount_minor,
      received_at, payer: body.payer, memo: body.memo, recurring_id: target?.recurring_id ?? null, recurring_month: target?.recurring_month ?? null,
      reversed: false, reversal_reason: null }] }
  })
}

export async function reverseIncome(demo: boolean, income: IncomeRecord, reason: string, request: string) {
  if (!demo) return api('/api/income', { action: 'reverse', income: { request_id: request, income_id: income.id, reason: reason.trim() } })
  await locked((f) => {
    const incomes = f.incomes ?? []
    const current = incomes.find((r) => r.id === income.id)
    if (!current) throw Error(errors.INCOME_NOT_FOUND)
    if (current.reversed) throw Error(errors.INCOME_ALREADY_REVERSED)
    return { incomes: incomes.map((r) => r.id === income.id ? { ...r, reversed: true, reversal_reason: reason.trim() } : r) }
  })
}

export async function saveRecurring(demo: boolean, input: RecurringInput, existing: RecurringIncome | null, active: boolean, request: string) {
  const body = {
    name: input.name.trim(), category_id: input.category_id, account_id: input.account_id, amount_minor: input.amount_minor,
    day_of_month: Number(input.day_of_month), active,
    ...(existing ? { id: existing.id, expected_version: String(existing.version) } : { request_id: request, starts_on: input.starts_on + '-01' }),
  }
  if (!demo) return api('/api/income', { action: 'recurring', income: body })
  await locked((f) => {
    const plans = f.recurringIncomes ?? []
    if (active && plans.some((p) => p.active && p.id !== existing?.id && p.name.toLowerCase() === body.name.toLowerCase()))
      throw Error(errors.RECURRING_INCOME_NAME_TAKEN)
    if (!existing) return { recurringIncomes: [...plans, { id: request, name: body.name, category_id: body.category_id, account_id: body.account_id,
      amount_minor: body.amount_minor, day_of_month: body.day_of_month, starts_on: input.starts_on + '-01', active: true, version: 1 }] }
    const current = plans.find((p) => p.id === existing.id)
    if (!current) throw Error(errors.RECURRING_INCOME_NOT_FOUND)
    if (current.version !== existing.version) throw Error(errors.RECURRING_INCOME_VERSION_CONFLICT)
    return { recurringIncomes: plans.map((p) => p.id === existing.id ? { ...p, name: body.name, category_id: body.category_id, account_id: body.account_id,
      amount_minor: body.amount_minor, day_of_month: body.day_of_month, active, version: p.version + 1 } : p) }
  })
}
