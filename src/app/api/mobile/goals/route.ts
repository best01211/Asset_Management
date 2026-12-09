import { financeJson, requireFinanceUser } from '@/lib/finance-api'
import { goalProgress, stateLabels, type Contribution, type Goal, type SavingsAccount } from '@/lib/goals'
import { today } from '@/lib/local-finance'

// The Android 목표 저축 screen: each goal's progress and pace. Saving or withdrawing goes to
// POST /api/goals { action: 'contribute' }; creating and editing goals stays on the web.
export async function GET() {
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  const date = today()
  const { data, error } = await supabase.rpc('goals_workspace', { p_month: date.slice(0, 7) + '-01' })
  if (error || !data) return financeJson({ error: 'GOALS_WORKSPACE_FAILED' }, 500)
  const ws = data as { goals: Goal[]; contributions: Contribution[]; accounts: SavingsAccount[] }
  const account = new Map(ws.accounts.map((a) => [a.id, a.name]))
  const order = { active: 0, achieved: 1, closed: 2 }

  return financeJson({
    today: date,
    goals: [...ws.goals].sort((a, b) => order[a.status] - order[b.status]).map((goal) => {
      const p = goalProgress(goal, ws.contributions, date)
      return {
        id: goal.id, name: goal.name, status: goal.status, account_id: goal.account_id, account: account.get(goal.account_id) ?? null,
        target_minor: p.target.toString(), saved_minor: p.saved.toString(), remaining_minor: p.remaining.toString(),
        percent: p.percent, target_date: goal.target_date,
        required_minor: p.required === null ? null : p.required.toString(),
        pace_minor: p.pace === null ? null : p.pace.toString(), projected: p.projected,
        state: p.state, state_label: stateLabels[p.state],
      }
    }),
    accounts: ws.accounts.map(({ id, name }) => ({ id, name })),
  })
}
