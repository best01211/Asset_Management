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
  const { data, error } = await supabase.rpc('goals_workspace', { p_month: value + '-01' })
  if (error) return reply({ error: 'GOALS_WORKSPACE_FAILED' }, 500)
  return reply(data)
}

const statuses: Record<string, number> = {
  GOAL_REQUEST_CONFLICT: 409, GOAL_NAME_TAKEN: 409, GOAL_VERSION_CONFLICT: 409, SETTINGS_VERSION_CONFLICT: 409,
  GOAL_NOT_FOUND: 404, GOAL_ACCOUNT_INVALID: 422, GOAL_NOT_ACTIVE: 422, GOAL_WITHDRAWAL_EXCEEDS_SAVED: 422,
  GOAL_TRANSFER_ACCOUNT_INVALID: 422, CONFIRMED_LEDGER_IMMUTABLE: 409, INVALID_INPUT: 400,
}
const rpcs = { create: 'create_savings_goal', update: 'update_savings_goal', contribute: 'record_goal_contribution' } as const

export async function POST(request: NextRequest) {
  let input: Record<string, unknown>
  try { input = await request.json() } catch { return reply({ error: 'INVALID_INPUT' }, 400) }
  const action = input?.action
  const body = input?.goal as Record<string, unknown> | undefined
  let call: () => PromiseLike<{ data: unknown; error: { message: string } | null }>
  const { supabase, response } = await session()
  if (action === 'settings') {
    const income = input.monthly_income_minor, version = input.expected_version
    if ((income !== null && (typeof income !== 'string' || !/^(0|[1-9]\d{0,15})$/.test(income)))
      || !Number.isInteger(version) || (version as number) < 0) return reply({ error: 'INVALID_INPUT' }, 400)
    if (!supabase) return response
    call = () => supabase.rpc('save_savings_settings', { p_monthly_income: income, p_expected_version: version })
  } else {
    if ((action !== 'create' && action !== 'update' && action !== 'contribute') || !body || typeof body !== 'object'
      || (action !== 'update' && !isUuid(body.request_id)) || (action !== 'create' && !isUuid(body.goal_id))) return reply({ error: 'INVALID_INPUT' }, 400)
    if (!supabase) return response
    call = () => supabase.rpc(rpcs[action], { p: body })
  }
  const { data, error } = await call()
  if (error) {
    const code = Object.keys(statuses).find((key) => error.message.includes(key))
    return reply({ error: code ?? 'GOAL_SAVE_FAILED' }, code ? statuses[code] : 500)
  }
  return reply(data)
}
