import { financeJson, requireFinanceUser } from '@/lib/finance-api'
import type { CategoryOption } from '@/lib/category-catalog'
import { suggestMovement, type MovementCard } from '@/lib/bank-movement-suggestion'
import type { BankMovementRow } from '../mobile/bank-movements/route'

// The web review list for deposits and withdrawals read from bank app notifications.
// GET lists the movements waiting for a decision with the accounts and categories each choice needs.
// Deciding one goes through the same POST as the phone app, so both record it the same way.
export { POST } from '../mobile/bank-movements/route'

type Row = { id: string; name: string; parent_id: string | null; sort_order: number; transaction_type: string }
type Group = { id: string; name: string; sort_order: number }

export async function GET() {
  const { supabase, user, response } = await requireFinanceUser()
  if (!supabase) return response
  const [movements, accounts, categories, groups, cards] = await Promise.all([
    supabase.rpc('list_bank_movements', { p_limit: 100 }),
    supabase.from('financial_accounts').select('id,name').eq('user_id', user.id).eq('kind', 'asset')
      .eq('currency', 'KRW').eq('active', true).order('name').returns<{ id: string; name: string }[]>(),
    supabase.from('categories').select('id,name,parent_id,sort_order,transaction_type').eq('user_id', user.id)
      .eq('is_active', true).returns<Row[]>(),
    supabase.from('category_groups').select('id,name,sort_order').eq('user_id', user.id).returns<Group[]>(),
    supabase.from('payment_cards').select('id,name,account_id').eq('user_id', user.id).eq('kind', 'check').eq('active', true)
      .order('name').returns<MovementCard[]>(),
  ])
  if (movements.error || accounts.error || categories.error || groups.error || cards.error) return financeJson({ error: 'BANK_MOVEMENTS_FAILED' }, 500)
  const byId = new Map((groups.data ?? []).map((g) => [g.id, g]))
  const option = (c: Row): CategoryOption => {
    const g = c.parent_id ? byId.get(c.parent_id) : undefined
    return { id: c.id, name: c.name, group: g?.name, group_order: g?.sort_order, sort_order: c.sort_order }
  }
  const rows = categories.data ?? []
  const expense = rows.filter((c) => c.transaction_type === 'expense').map(option)
  const income = rows.filter((c) => c.transaction_type === 'income').map(option)
  const list = (movements.data ?? []) as BankMovementRow[]
  return financeJson({
    movements: list.map((m) => ({ ...m, suggestion: suggestMovement(m, cards.data ?? [], expense, income) })),
    cards: cards.data ?? [],
    accounts: accounts.data ?? [],
    expense_categories: expense,
    income_categories: income,
  })
}
