import { NextRequest, NextResponse } from 'next/server'
import { isUuid } from '@/lib/supabase/pending-expenses'
import { createClient } from '@/lib/supabase/server'

function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}
const month = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && value >= '1901-01' && value <= '9989-12'

async function session() {
  const supabase = await createClient()
  if (!supabase) return { response: reply({ error: 'SUPABASE_NOT_CONFIGURED' }, 503) }
  const { data: { user }, error } = await supabase.auth.getUser()
  if (error || !user) return { response: reply({ error: 'UNAUTHORIZED' }, 401) }
  return { supabase }
}

export async function GET(request: NextRequest) {
  const value = request.nextUrl.searchParams.get('month')
  if (!month(value)) return reply({ error: 'INVALID_INPUT' }, 400)
  const { supabase, response } = await session()
  if (!supabase) return response
  const { data, error } = await supabase.rpc('income_workspace', { p_month: value + '-01' })
  if (error) return reply({ error: 'INCOME_WORKSPACE_FAILED' }, 500)
  return reply(data)
}

// RECURRING_INCOME_NOT_FOUND contains INCOME_NOT_FOUND: longer codes are matched first.
const statuses: Record<string, number> = {
  RECURRING_INCOME_NAME_TAKEN: 409, RECURRING_INCOME_VERSION_CONFLICT: 409, RECURRING_INCOME_NOT_FOUND: 404,
  INCOME_REQUEST_CONFLICT: 409, INCOME_ALREADY_RECEIVED: 409, INCOME_ALREADY_REVERSED: 409, INCOME_NOT_FOUND: 404,
  INCOME_ACCOUNT_INVALID: 422, INCOME_CATEGORY_INVALID: 422, INCOME_CATEGORY_DIVIDEND: 422, INVALID_INPUT: 400,
}
const rpcs = { record: 'record_income', reverse: 'reverse_income', recurring: 'save_recurring_income' } as const

export async function POST(request: NextRequest) {
  let input: Record<string, unknown>
  try { input = await request.json() } catch { return reply({ error: 'INVALID_INPUT' }, 400) }
  const action = input?.action
  const body = input?.income as Record<string, unknown> | undefined
  if ((action !== 'record' && action !== 'reverse' && action !== 'recurring') || !body || typeof body !== 'object' || Array.isArray(body)
    || (action === 'recurring' ? body.id == null ? !isUuid(body.request_id) : !isUuid(body.id) : !isUuid(body.request_id))
    || (action === 'reverse' && !isUuid(body.income_id))) return reply({ error: 'INVALID_INPUT' }, 400)
  const { supabase, response } = await session()
  if (!supabase) return response
  const { data, error } = await supabase.rpc(rpcs[action], { p: body })
  if (error) {
    const code = Object.keys(statuses).find((key) => error.message.includes(key))
    return reply({ error: code ?? 'INCOME_SAVE_FAILED' }, code ? statuses[code] : 500)
  }
  return reply(data)
}
