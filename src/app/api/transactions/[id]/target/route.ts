import type { NextRequest } from 'next/server'
import { financeJson, financeRpcError, requireFinanceUser } from '@/lib/finance-api'
import { isUuid } from '@/lib/supabase/pending-expenses'

/** Sets who a confirmed purchase, fee or loan interest was for; an empty target returns it to the default. */
export async function PUT(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params
  const input = await request.json().catch(() => null)
  if (!isUuid(id) || !input || (input.target_id !== null && !isUuid(input.target_id))) return financeJson({ error: 'INVALID_INPUT' }, 400)
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  const { data, error } = await supabase.rpc('set_transaction_target', { p_id: id, p_target: input.target_id })
  return error ? financeRpcError(error, 'TARGET_SAVE_FAILED') : financeJson({ target_id: data })
}
