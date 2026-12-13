import type { NextRequest } from 'next/server'
import { financeJson, financeRpcError, requireFinanceUser } from '@/lib/finance-api'
import { isUuid } from '@/lib/supabase/pending-expenses'

/** Shows a confirmed transaction under another merchant name; the ledger keeps the posted one. An empty name clears it. */
export async function PUT(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params
  const input = await request.json().catch(() => null)
  if (!isUuid(id) || !input || typeof input.name !== 'string' || [...input.name.trim()].length > 80) return financeJson({ error: 'INVALID_INPUT' }, 400)
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  const { error } = await supabase.rpc('rename_transaction_merchant', { p_id: id, p_name: input.name.trim() })
  return error ? financeRpcError(error, 'MERCHANT_RENAME_FAILED') : financeJson({ saved: true })
}
