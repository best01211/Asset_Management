import type { NextRequest } from 'next/server'
import { financeJson, financeRpcError, requireFinanceUser } from '@/lib/finance-api'
import { isUuid, validVersion } from '@/lib/supabase/pending-expenses'

// The Android review list for deposits and withdrawals read from bank app notifications.
// GET lists the movements waiting for a decision, with the accounts and income categories the choices need.
// POST records one as the user decided: a transfer between their own accounts, an expense, income, or nothing.
// Posting goes through the same transfer, expense and income functions as the rest of the app.
const actions = ['transfer', 'expense', 'income', 'dismiss']

export async function GET() {
  const { supabase, user, response } = await requireFinanceUser()
  if (!supabase) return response
  const [movements, accounts, categories] = await Promise.all([
    supabase.rpc('list_bank_movements', { p_limit: 100 }),
    supabase.from('financial_accounts').select('id,name').eq('user_id', user.id).eq('kind', 'asset')
      .eq('currency', 'KRW').eq('active', true).order('name').returns<{ id: string; name: string }[]>(),
    supabase.from('categories').select('id,name').eq('user_id', user.id).eq('transaction_type', 'income')
      .eq('is_active', true).order('sort_order').order('name').returns<{ id: string; name: string }[]>(),
  ])
  if (movements.error || accounts.error || categories.error) return financeJson({ error: 'BANK_MOVEMENTS_FAILED' }, 500)
  return financeJson({ movements: movements.data ?? [], accounts: accounts.data ?? [], income_categories: categories.data ?? [] })
}

export async function POST(request: NextRequest) {
  let b: Record<string, unknown> | null
  try { b = await request.json() } catch { return financeJson({ error: 'INVALID_JSON' }, 400) }
  if (!b || !isUuid(b.id) || !validVersion(b.expected_version)
    || typeof b.action !== 'string' || !actions.includes(b.action)
    || (b.category_id != null && !isUuid(b.category_id))
    || (b.other_account_id != null && !isUuid(b.other_account_id))) {
    return financeJson({ error: 'INVALID_INPUT' }, 400)
  }
  const { supabase, user, response } = await requireFinanceUser()
  if (!supabase) return response

  const { data, error } = await supabase.rpc('resolve_bank_movement', {
    p_id: b.id, p_expected_version: b.expected_version, p_action: b.action,
    p_category_id: b.category_id ?? null, p_other_account_id: b.other_account_id ?? null,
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
