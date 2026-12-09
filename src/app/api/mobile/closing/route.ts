import type { NextRequest } from 'next/server'
import { financeJson, requireFinanceUser } from '@/lib/finance-api'
import { isBudgetMonth } from '@/lib/monthly-budget'
import type { Snapshot } from '@/lib/monthly-report'
import { shiftMonth } from '@/lib/period-analysis'

// The Android 결산 screen: the month's spending, income, net assets and savings rate against the month before,
// and where the money went. Report files stay on the web.
// latest_version counts the saved closings: 0 means the month was never confirmed.
type Closing = { current: Snapshot; latest_version: number | null }

const sum = (rows: { amount_minor: string }[] | undefined) => (rows ?? []).reduce((s, r) => s + BigInt(r.amount_minor), 0n)

function figures(s: Snapshot | null) {
  if (!s) return null
  const spending = BigInt(s.ledger.spending_minor)
  const income = sum(s.income)
  return {
    spending, income,
    net: s.known_net_assets_minor === null ? null : BigInt(s.known_net_assets_minor),
    rate: income > 0n ? Number((income - spending) * 1000n / income) / 10 : null,
  }
}

export async function GET(request: NextRequest) {
  const month = request.nextUrl.searchParams.get('month')
  if (!isBudgetMonth(month)) return financeJson({ error: 'INVALID_INPUT' }, 400)
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  const [current, previous] = await Promise.all([month, shiftMonth(month, -1)].map((m) =>
    supabase.rpc('get_monthly_financial_closing', { p_month: m + '-01', p_version: null })))
  if (current.error || !current.data) return financeJson({ error: 'CLOSING_REQUEST_FAILED' }, 500)
  const data = current.data as Closing
  const now = figures(data.current)!
  const before = previous.error ? null : figures((previous.data as Closing | null)?.current ?? null)
  const diff = (a: bigint | null, b: bigint | null | undefined) => a === null || b == null ? null : (a - b).toString()
  const categories = [...data.current.ledger.categories].sort((a, b) => Number(BigInt(b.amount_minor) - BigInt(a.amount_minor)))

  return financeJson({
    month,
    confirmed: (data.latest_version ?? 0) > 0,
    spending_minor: now.spending.toString(),
    spending_change_minor: diff(now.spending, before?.spending),
    income_minor: now.income.toString(),
    income_change_minor: diff(now.income, before?.income),
    net_minor: now.net === null ? null : now.net.toString(),
    net_change_minor: diff(now.net, before?.net),
    unknown_balance_count: data.current.unknown_balance_count,
    savings_rate: now.rate,
    categories: categories.slice(0, 6).map((c) => ({ name: c.name, amount_minor: c.amount_minor })),
  })
}
