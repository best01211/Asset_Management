import type { NextRequest } from 'next/server'
import { financeJson, financeRpcError, requireFinanceUser } from '@/lib/finance-api'
import { isUuid, validVersion } from '@/lib/supabase/pending-expenses'

/** Leaves a payment waiting for approval out of the books. Used by the web review screen and the Android app. */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params
  let body: { expected_version?: unknown } | null
  try { body = await request.json() } catch { return financeJson({ error: 'INVALID_JSON' }, 400) }
  if (!isUuid(id) || !body || !validVersion(body.expected_version)) return financeJson({ error: 'INVALID_INPUT' }, 400)
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  const { data, error } = await supabase.rpc('dismiss_pending_transaction', {
    p_pending_id: id, p_expected_version: body.expected_version,
  })
  if (error?.message === 'STALE_OR_NOT_REVIEWABLE') return financeJson({ error: error.message }, 409)
  return error ? financeRpcError(error, 'PENDING_DISMISS_FAILED') : financeJson(data)
}
