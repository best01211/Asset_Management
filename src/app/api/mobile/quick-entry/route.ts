import type { NextRequest } from 'next/server'
import { financeJson, requireFinanceUser } from '@/lib/finance-api'
import { approveExpense, isUuid } from '@/lib/supabase/pending-expenses'

// The Android `+` screen: the user types an expense themself, so saving it is their approval.
// It goes through the same manual draft and approval RPCs as the web, so the ledger rules are unchanged.
// `request_id` makes a retry after a lost response return the same transaction instead of a second one.
export async function POST(request: NextRequest) {
  let b: Record<string, unknown> | null
  try { b = await request.json() } catch { return financeJson({ error: 'INVALID_JSON' }, 400) }
  if (!b || !isUuid(b.request_id) || typeof b.merchant !== 'string' || !b.merchant.trim() || b.merchant.trim().length > 200
    || typeof b.amount_minor !== 'number' || !Number.isSafeInteger(b.amount_minor) || b.amount_minor <= 0
    || typeof b.occurred_at !== 'string' || !Number.isFinite(Date.parse(b.occurred_at))
    || typeof b.payment_method !== 'string' || !['credit_card', 'debit_card', 'cash'].includes(b.payment_method)
    || !isUuid(b.payment_account_id) || !isUuid(b.category_id) || (b.card_id != null && !isUuid(b.card_id))) {
    return financeJson({ error: 'INVALID_INPUT' }, 400)
  }
  const { supabase, user, response } = await requireFinanceUser()
  if (!supabase) return response

  const { data, error } = await supabase.rpc('create_manual_pending_expense', {
    p_merchant: b.merchant.trim(), p_amount_minor: b.amount_minor, p_occurred_at: b.occurred_at,
    p_payment_method: b.payment_method, p_payment_account_id: b.payment_account_id, p_category_id: b.category_id,
    p_request_id: b.request_id, p_card_id: b.card_id ?? null,
  })
  if (error?.message === 'MANUAL_REQUEST_CONFLICT') return financeJson({ error: error.message }, 409)
  if (error?.message === 'CARD_ACCOUNT_MISMATCH') return financeJson({ error: error.message }, 422)
  if (error) return financeJson({ error: 'CREATE_PENDING_FAILED' }, 422)

  const pendingId = (data as { pending_transaction_id: string }).pending_transaction_id
  const { data: pending, error: readError } = await supabase.from('pending_transactions')
    .select('status,version,confirmed_transaction_id').eq('user_id', user.id).eq('id', pendingId)
    .single<{ status: string; version: number; confirmed_transaction_id: string | null }>()
  if (readError || !pending) return financeJson({ error: 'CREATE_PENDING_FAILED' }, 500)
  if (pending.status === 'confirmed') {
    return financeJson({ pending_transaction_id: pendingId, transaction_id: pending.confirmed_transaction_id, replayed: true })
  }

  const approved = await approveExpense(supabase, pendingId, { expected_version: pending.version, idempotency_key: b.request_id })
  if (approved.status !== 200) {
    // The draft stays in the review list, where the user can approve it later.
    return financeJson({ ...approved.body, pending_transaction_id: pendingId }, approved.status)
  }
  return financeJson({ pending_transaction_id: pendingId, result: approved.body }, 201)
}
