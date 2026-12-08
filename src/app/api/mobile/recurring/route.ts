import type { NextRequest } from 'next/server'
import { financeJson, requireFinanceUser } from '@/lib/finance-api'
import { today } from '@/lib/local-finance'
import { isBudgetMonth } from '@/lib/monthly-budget'
import { monthTotals, paymentStatuses, recurringDueLabel, type RecurringMonth } from '@/lib/recurring-payments'

// The Android 정기 결제 screen: the month's payments with their state and the won totals.
export async function GET(request: NextRequest) {
  const date = today()
  const month = request.nextUrl.searchParams.get('month') ?? date.slice(0, 7)
  if (!isBudgetMonth(month) || month > '9997-12') return financeJson({ error: 'INVALID_INPUT' }, 400)
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  const { data, error } = await supabase.rpc('read_recurring_month', { p_month: month + '-01', p_home: false })
  if (error || !data) return financeJson({ error: 'RECURRING_READ_FAILED' }, 500)
  const ws = data as RecurringMonth
  const won = monthTotals(ws.occurrences).get('KRW') ?? { expected: 0n, actual: 0n, remaining: 0n }
  const service = new Map(ws.services.map((s) => [s.id, s]))

  return financeJson({
    month,
    today: ws.today ?? date,
    expected_minor: won.expected.toString(),
    paid_minor: won.actual.toString(),
    remaining_minor: won.remaining.toString(),
    foreign_count: ws.occurrences.filter((o) => o.currency !== 'KRW' && o.status !== 'skipped').length,
    payments: [...ws.occurrences].sort((a, b) => a.due_on.localeCompare(b.due_on) || a.name.localeCompare(b.name, 'ko')).map((o) => ({
      id: o.id,
      name: o.name,
      due_on: o.due_on,
      currency: o.currency,
      amount_minor: o.status === 'completed' ? o.actual_minor : o.amount_minor,
      status: o.status,
      status_label: o.status === 'scheduled' && BigInt(o.remaining_minor) > 0n ? recurringDueLabel(ws.today ?? date, o.due_on) : paymentStatuses[o.status],
      account: service.get(o.service_id)?.account_name ?? null,
    })),
  })
}
