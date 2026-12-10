import type { NextRequest } from 'next/server'
import { financeJson, financeRpcError, requireFinanceUser } from '@/lib/finance-api'
import { isUuid } from '@/lib/supabase/pending-expenses'
import type { SupabaseClient } from '@supabase/supabase-js'

type TargetRow = { id: string; name: string; sort_order: number; is_default: boolean }

async function list(supabase: SupabaseClient) {
  const read = () => supabase.from('spending_targets').select('id,name,sort_order,is_default').order('sort_order').order('name').returns<TargetRow[]>()
  let result = await read()
  // Someone who has never opened the catalog gets the default targets on first use.
  if (!result.error && result.data.length === 0) {
    const created = await supabase.rpc('initialize_spending_targets')
    if (created.error) return financeRpcError(created.error, 'TARGET_READ_FAILED')
    result = await read()
  }
  return result.error ? financeJson({ error: 'TARGET_READ_FAILED' }, 500) : financeJson({ targets: result.data })
}

export async function GET() {
  const { supabase, response } = await requireFinanceUser()
  return supabase ? list(supabase) : response
}

/** Adds a target, or renames and reorders one. */
export async function PUT(request: NextRequest) {
  const input = await request.json().catch(() => null)
  if (!input || (input.id !== null && !isUuid(input.id)) || typeof input.name !== 'string' || !input.name.trim()
    || [...input.name.trim()].length > 24 || !Number.isSafeInteger(input.sort_order) || input.sort_order < 0 || input.sort_order > 1_000_000) {
    return financeJson({ error: 'INVALID_INPUT' }, 400)
  }
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  const { error } = await supabase.rpc('save_spending_target', { p_id: input.id, p_name: input.name.trim(), p_sort: input.sort_order })
  return error ? financeRpcError(error, 'TARGET_SAVE_FAILED') : list(supabase)
}

/** Deletes a target; its transactions go back to the default target. */
export async function DELETE(request: NextRequest) {
  const id = request.nextUrl.searchParams.get('id')
  if (!isUuid(id)) return financeJson({ error: 'INVALID_INPUT' }, 400)
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  const { error } = await supabase.rpc('delete_spending_target', { p_id: id })
  return error ? financeRpcError(error, 'TARGET_DELETE_FAILED') : list(supabase)
}
