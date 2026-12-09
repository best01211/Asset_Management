import { financeJson, requireFinanceUser } from '@/lib/finance-api'
import { seoulDay, type IncomeRecord } from '@/lib/income'
import { today } from '@/lib/local-finance'
import type { RecurringMonth } from '@/lib/recurring-payments'

// The short figures beside each item of the Android 전체 menu. Each one is left out (null) when its data fails.
export async function GET() {
  const { supabase, user, response } = await requireFinanceUser()
  if (!supabase) return response
  const date = today()
  const month = date.slice(0, 7) + '-01'
  const [income, recurring, goals, statements] = await Promise.all([
    supabase.rpc('income_workspace', { p_month: month }),
    supabase.rpc('read_recurring_month', { p_month: month, p_home: false }),
    supabase.from('savings_goals').select('id', { count: 'exact', head: true }).eq('user_id', user.id).eq('status', 'active'),
    supabase.rpc('list_card_statements', { p_month: month }),
  ])
  const records = (income.data as { records?: IncomeRecord[] } | null)?.records
  const occurrences = (recurring.data as RecurringMonth | null)?.occurrences
  const bills = Array.isArray(statements.data) ? statements.data as { due_on: string; remaining_minor: string }[] : null
  const nextDue = bills?.filter((b) => BigInt(b.remaining_minor) > 0n && b.due_on >= date).map((b) => b.due_on).sort()[0] ?? null

  return financeJson({
    income_minor: income.error || !records ? null : records
      .filter((r) => !r.reversed && seoulDay(r.received_at).startsWith(date.slice(0, 7)))
      .reduce((s, r) => s + BigInt(r.amount_minor), 0n).toString(),
    recurring_left: recurring.error || !occurrences ? null
      : occurrences.filter((o) => o.currency === 'KRW' ? BigInt(o.remaining_minor) > 0n : o.status === 'scheduled').length,
    goals_active: goals.error ? null : goals.count,
    statement_due: statements.error ? null : nextDue,
  })
}
