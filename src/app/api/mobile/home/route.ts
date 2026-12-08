import { financeJson, requireFinanceUser } from '@/lib/finance-api'
import { today } from '@/lib/local-finance'
import { monthEnd } from '@/lib/home-dates'
import type { MonthlyBudget } from '@/lib/monthly-budget'
import type { RecurringMonth } from '@/lib/recurring-payments'
import { readPages } from '@/lib/supabase/ledger-category'
import { loadHistory } from '@/lib/supabase/transaction-history'

// One call for the Android home screen: this month's spending and budget, the review queue,
// unread notification failures, upcoming recurring payments and the latest confirmed transactions.
type ReviewRow = { status: string; amount_minor: string; currency: string }

export async function GET() {
  const { supabase, user, response } = await requireFinanceUser()
  if (!supabase) return response
  const date = today()
  const month = date.slice(0, 7)
  const [recurring, budget, review, recovery, history] = await Promise.all([
    supabase.rpc('read_recurring_month', { p_month: month + '-01', p_home: true }),
    supabase.rpc('get_monthly_budget', { p_month: month + '-01' }),
    readPages<ReviewRow>((start, end) => supabase.from('pending_transactions').select('status,amount_minor::text,currency')
      .eq('user_id', user.id).in('status', ['pending_review', 'duplicate_suspected']).order('id').range(start, end).returns<ReviewRow[]>()),
    supabase.rpc('list_notification_recovery', { p_limit: 100 }),
    loadHistory(supabase, user.id, month + '-01', monthEnd(date)),
  ])

  const month_data = recurring.data as (RecurringMonth & { ledger_summary?: { spending_minor: string } }) | null
  let spent = month_data?.ledger_summary?.spending_minor ?? null
  if (spent === null) {
    const summary = await supabase.rpc('summarize_confirmed_purchases', { p_month: month + '-01' })
    spent = (summary.data as { spending_minor?: string } | null)?.spending_minor ?? null
  }
  const plan = budget.data as MonthlyBudget | null
  const won = (review ?? []).filter((row) => row.currency === 'KRW').reduce((sum, row) => sum + BigInt(row.amount_minor), 0n)
  const recoveryRows = recovery.data as unknown
  const recoveryEvents = Array.isArray(recoveryRows) ? recoveryRows
    : Array.isArray((recoveryRows as { events?: unknown[] } | null)?.events) ? (recoveryRows as { events: unknown[] }).events : null

  return financeJson({
    today: date,
    month,
    spent_minor: spent,
    budget_minor: plan?.total?.amount_minor ?? null,
    review: review ? {
      count: review.length,
      duplicate_count: review.filter((row) => row.status === 'duplicate_suspected').length,
      won_minor: won.toString(),
    } : null,
    recovery_count: recoveryEvents ? recoveryEvents.length : null,
    recurring: Array.isArray(month_data?.occurrences) ? month_data.occurrences
      .filter((item) => BigInt(item.remaining_minor) > 0n && item.due_on >= date)
      .sort((a, b) => a.due_on.localeCompare(b.due_on))
      .slice(0, 3)
      .map((item) => ({ id: item.id, name: item.name, due_on: item.due_on, amount_minor: item.remaining_minor, currency: item.currency })) : null,
    recent: history ? history.rows.slice(0, 5).map((row) => ({
      id: row.id, name: row.name, date: row.date, amount_minor: row.amount, currency: row.currency, kind: row.kind,
      category: row.categories[0]?.name ?? null, payment: row.payment ?? null,
    })) : null,
  })
}
