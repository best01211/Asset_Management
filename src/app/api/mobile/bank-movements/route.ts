import type { NextRequest } from 'next/server'
import { financeJson, financeRpcError, requireFinanceUser } from '@/lib/finance-api'
import { isUuid, validVersion } from '@/lib/supabase/pending-expenses'
import { suggestMovement, type MovementCard } from '@/lib/bank-movement-suggestion'

// The Android review list for deposits and withdrawals read from bank app notifications.
// GET lists the movements waiting for a decision, with the accounts and income categories the choices need.
// POST records one as the user decided: a transfer between their own accounts, an expense, income, or nothing.
// An expense may name the check card that paid it, such as a transit card's monthly bill.
// Posting goes through the same transfer, expense and income functions as the rest of the app.
export type BankMovementRow = { account_id: string; direction: string; counterparty: string | null; pair_id: string | null; card_purchase_id: string | null }
type Category = { id: string; name: string; transaction_type: string }
const actions = ['transfer', 'expense', 'income', 'dismiss']

export async function GET() {
  const { supabase, user, response } = await requireFinanceUser()
  if (!supabase) return response
  const [movements, accounts, categories, cards] = await Promise.all([
    supabase.rpc('list_bank_movements', { p_limit: 100 }),
    supabase.from('financial_accounts').select('id,name').eq('user_id', user.id).eq('kind', 'asset')
      .eq('currency', 'KRW').eq('active', true).order('name').returns<{ id: string; name: string }[]>(),
    supabase.from('categories').select('id,name,transaction_type').eq('user_id', user.id)
      .eq('is_active', true).order('sort_order').order('name').returns<Category[]>(),
    supabase.from('payment_cards').select('id,name,account_id').eq('user_id', user.id).eq('kind', 'check').eq('active', true)
      .order('name').returns<MovementCard[]>(),
  ])
  if (movements.error || accounts.error || categories.error || cards.error) return financeJson({ error: 'BANK_MOVEMENTS_FAILED' }, 500)
  const named = (type: string) => (categories.data ?? []).filter((c) => c.transaction_type === type).map(({ id, name }) => ({ id, name }))
  const income = named('income')
  const expense = named('expense')
  const list = (movements.data ?? []) as BankMovementRow[]
  return financeJson({
    movements: list.map((m) => ({ ...m, suggestion: suggestMovement(m, cards.data ?? [], expense, income) })),
    accounts: accounts.data ?? [], income_categories: income, cards: cards.data ?? [],
  })
}

export async function POST(request: NextRequest) {
  let b: Record<string, unknown> | null
  try { b = await request.json() } catch { return financeJson({ error: 'INVALID_JSON' }, 400) }
  if (!b || !isUuid(b.id) || !validVersion(b.expected_version)
    || typeof b.action !== 'string' || !actions.includes(b.action)
    || (b.category_id != null && !isUuid(b.category_id))
    || (b.other_account_id != null && !isUuid(b.other_account_id))
    || (b.card_id != null && (!isUuid(b.card_id) || b.action !== 'expense'))) {
    return financeJson({ error: 'INVALID_INPUT' }, 400)
  }
  const { supabase, user, response } = await requireFinanceUser()
  if (!supabase) return response

  const { data, error } = await supabase.rpc('resolve_bank_movement', {
    p_id: b.id, p_expected_version: b.expected_version, p_action: b.action,
    p_category_id: b.category_id ?? null, p_other_account_id: b.other_account_id ?? null,
    ...(b.card_id ? { p_card_id: b.card_id } : {}),
  })
  if (error?.message === 'STALE_OR_NOT_REVIEWABLE') {
    // A retry after a lost response finds the movement already decided; report that instead of an error.
    const { data: row } = await supabase.from('bank_movements').select('status,resolution,transaction_id')
      .eq('user_id', user.id).eq('id', b.id).maybeSingle<{ status: string; resolution: string | null; transaction_id: string | null }>()
    if (row && row.status !== 'pending_review') return financeJson({ ...row, replayed: true })
    return financeJson({ error: error.message }, 409)
  }
  if (error) return financeRpcError(error, 'BANK_MOVEMENT_RESOLVE_FAILED')
  return financeJson(data)
}
