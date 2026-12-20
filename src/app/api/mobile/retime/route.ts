import type { NextRequest } from 'next/server'
import { financeJson, requireFinanceUser } from '@/lib/finance-api'
import { parseRetime, retimeError } from '@/lib/mobile-retime'

// The Android 시각 고치기 page: moves a confirmed purchase, own transfer or card payment to a new date and time.
// The original is corrected and the same transaction recorded again at the new time, in one step, as on the web.
// POST { transaction_id, at, reason, request_id } → { transaction_id, reversal_id, revision, replayed }.
// The same request_id with the same values returns the first move instead of moving again.
export async function POST(request: NextRequest) {
  let body: unknown
  try { body = await request.json() } catch { return financeJson({ error: 'INVALID_JSON' }, 400) }
  const input = parseRetime(body)
  if (!input) return financeJson({ error: 'INVALID_INPUT' }, 400)
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  const { data, error } = await supabase.rpc('retime_transaction', {
    p_transaction_id: input.transactionId, p_occurred_at: input.at, p_reason: input.reason, p_idempotency_key: input.requestId,
  })
  if (error) {
    const failed = retimeError(error)
    return financeJson({ error: failed.error }, failed.status)
  }
  return financeJson(data)
}
