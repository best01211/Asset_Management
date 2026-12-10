import type { NextRequest } from 'next/server'
import { financeJson, financeRpcError, requireFinanceUser } from '@/lib/finance-api'
import { isBudgetMonth } from '@/lib/monthly-budget'
import { periodBounds } from '@/lib/target-summary'

/** Net spending per target for a month (YYYY-MM) or a year (YYYY). */
export async function GET(request: NextRequest) {
  const period = request.nextUrl.searchParams.get('period') ?? ''
  if (!/^\d{4}$/.test(period) && !isBudgetMonth(period)) return financeJson({ error: 'INVALID_INPUT' }, 400)
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  const { from, until } = periodBounds(period)
  const { data, error } = await supabase.rpc('summarize_spending_by_target', { p_from: from, p_until: until })
  return error ? financeRpcError(error, 'TARGET_SUMMARY_FAILED') : financeJson(data)
}
