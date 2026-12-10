import type { NextRequest } from 'next/server'
import { financeJson, requireFinanceUser } from '@/lib/finance-api'
import { analyzeBudget, isBudgetMonth, type BudgetWorkspaceData } from '@/lib/monthly-budget'

// Keep the categories response key for installed clients. Each editable row is a budget group.
export async function GET(request: NextRequest) {
  const month = request.nextUrl.searchParams.get('month')
  if (!isBudgetMonth(month)) return financeJson({ error: 'INVALID_INPUT' }, 400)
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  const { data, error } = await supabase.rpc('read_budget_workspace', { p_month: month + '-01' })
  if (error || !data) return financeJson({ error: 'MONTHLY_BUDGET_READ_FAILED' }, 500)
  const ws = data as BudgetWorkspaceData
  const a = analyzeBudget(ws)
  const previous = new Map((ws.previous?.groups ?? []).map((c) => [c.group_id, c.spent_minor]))
  const usage = a.target && a.target > 0n ? Number(a.spent * 1000n / a.target) / 10 : null

  return financeJson({
    month,
    today: ws.today,
    total_minor: a.target === null ? null : a.target.toString(),
    total_version: ws.total?.version ?? 0,
    spent_minor: a.spent.toString(),
    scheduled_minor: a.pendingWon.toString(),
    remaining_minor: a.remaining === null ? null : a.remaining.toString(),
    usage_percent: usage,
    categories: a.groups.map((c) => ({
      id: c.group_id,
      name: c.name,
      spent_minor: c.actual.toString(),
      budget_minor: c.limit === null ? null : c.limit.toString(),
      version: c.version ?? 0,
      status: c.status,
      percent: c.usage === null ? null : Number(c.usage) / 10,
      previous_minor: previous.get(c.group_id) ?? null,
    })),
  })
}
