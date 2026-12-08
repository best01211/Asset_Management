import type { NextRequest } from 'next/server'
import { financeJson, requireFinanceUser } from '@/lib/finance-api'
import { addMonths, recurringStatus, seoulDay, stateLabels, type IncomeAccount, type IncomeCategory, type IncomeRecord, type RecurringIncome } from '@/lib/income'
import { dec, mul, scale, type Book } from '@/lib/investment-book'
import { today } from '@/lib/local-finance'

// The Android 수입 screen: the month's received income, recurring incomes with their state and the receipts,
// plus the categories and accounts the entry form needs. Recording goes to POST /api/income.
// Like the web income screen, net dividends from the investment book count as income (managed on the investment screen).
const isMonth = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && value >= '1901-01' && value <= '9989-12'

export async function GET(request: NextRequest) {
  const date = today()
  const month = request.nextUrl.searchParams.get('month') ?? date.slice(0, 7)
  if (!isMonth(month)) return financeJson({ error: 'INVALID_INPUT' }, 400)
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  const [{ data, error }, investments] = await Promise.all([
    supabase.rpc('income_workspace', { p_month: month + '-01' }),
    supabase.rpc('read_investment_workspace'),
  ])
  if (error || !data) return financeJson({ error: 'INCOME_WORKSPACE_FAILED' }, 500)
  const ws = data as { categories: IncomeCategory[]; accounts: IncomeAccount[]; records: IncomeRecord[]; recurring: RecurringIncome[] }
  const book = investments.error ? null : investments.data as Book
  const dividends: IncomeRecord[] = (book?.events ?? []).filter((e) => e.kind === 'dividend' && !e.cancelled).map((e) => ({
    id: 'investment:' + e.id, category_id: 'investment-dividend', account_id: e.account,
    amount_minor: ((mul(dec(e.gross) - dec(e.fee) - dec(e.tax), e.rate ? dec(e.rate) : 0n) + scale / 2n) / scale).toString(),
    received_at: e.at, payer: e.name || e.symbol || '증권 배당', memo: '', recurring_id: null, recurring_month: null, reversed: false, reversal_reason: null,
  }))
  const live = [...ws.records.filter((r) => !r.reversed), ...dividends].sort((a, b) => b.received_at.localeCompare(a.received_at))
  const inMonth = (m: string) => live.filter((r) => seoulDay(r.received_at).startsWith(m))
  const sum = (rows: IncomeRecord[]) => rows.reduce((s, r) => s + BigInt(r.amount_minor), 0n)
  const received = inMonth(month)
  const category = new Map([...ws.categories.map((c): [string, string] => [c.id, c.name]), ['investment-dividend', '배당']])
  const account = new Map([...ws.accounts, ...(book?.accounts ?? [])].map((a) => [a.id, a.name]))

  return financeJson({
    month,
    today: date,
    received_minor: sum(received).toString(),
    received_count: received.length,
    previous_minor: sum(inMonth(addMonths(month, -1))).toString(),
    recurring: recurringStatus(ws.recurring, ws.records, month, date).map((row) => ({
      id: row.plan.id, name: row.plan.name, due_on: row.due, amount_minor: row.plan.amount_minor,
      account: account.get(row.plan.account_id) ?? null, category_id: row.plan.category_id, account_id: row.plan.account_id,
      state: row.state, state_label: stateLabels[row.state],
    })),
    records: received.map((r) => ({
      id: r.id, received_at: r.received_at, amount_minor: r.amount_minor, payer: r.payer, memo: r.memo,
      category: category.get(r.category_id) ?? null, account: account.get(r.account_id) ?? null,
    })),
    dividends_missing: investments.error ? true : undefined,
    categories: ws.categories.filter((c) => !c.investment_only).map(({ id, name }) => ({ id, name })),
    accounts: ws.accounts,
  })
}
