import type { NextRequest } from 'next/server'
import { financeJson, requireFinanceUser } from '@/lib/finance-api'
import { isUuid } from '@/lib/supabase/pending-expenses'

/** Changes the card recorded for confirmed check-card purchases. A null card means paid from the account without a card. */
export async function PATCH(request: NextRequest) {
  const input = await request.json().catch(() => null)
  const ids: unknown = input?.transaction_ids
  if (!Array.isArray(ids) || !ids.length || ids.length > 100 || !ids.every(isUuid) || new Set(ids).size !== ids.length
    || !(input.card_id === null || isUuid(input.card_id))) return financeJson({ error: 'INVALID_INPUT' }, 400)
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  const failed: { id: string; error: string }[] = []
  for (const id of ids as string[]) {
    const { error } = await supabase.rpc('set_transaction_card', { p_transaction_id: id, p_card_id: input.card_id })
    if (error) failed.push({ id, error: /^[A-Z_]+$/.test(error.message) ? error.message : 'CARD_CHANGE_FAILED' })
  }
  return financeJson({ saved: ids.length - failed.length, failed }, failed.length === ids.length ? 422 : 200)
}
