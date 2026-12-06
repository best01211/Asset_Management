import { NextRequest, NextResponse } from 'next/server'
import { isUuid } from '@/lib/supabase/pending-expenses'
import { createClient } from '@/lib/supabase/server'

function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}
const month = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && value >= '1900-01' && value <= '9997-12'
function shift(value: string, offset: number) {
  const index = Number(value.slice(0, 4)) * 12 + Number(value.slice(5, 7)) - 1 + offset
  return Math.floor(index / 12) + '-' + String(index % 12 + 1).padStart(2, '0')
}

async function session() {
  const supabase = await createClient()
  if (!supabase) return { response: reply({ error: 'SUPABASE_NOT_CONFIGURED' }, 503) }
  const { data: { user }, error } = await supabase.auth.getUser()
  if (error || !user) return { response: reply({ error: 'UNAUTHORIZED' }, 401) }
  return { supabase }
}

type Installment = { merchant: string; account_name: string; payment_number: number; payment_count: number; principal_minor: string | null; fee_minor: string | null; needs_review: boolean }
type Occurrence = { name: string; due_on: string; currency: string; remaining_minor: string; status: string }

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const view = params.get('view'), from = params.get('from')
  if (view !== 'workspace' && !(view === 'forecast' && month(from))) return reply({ error: 'INVALID_INPUT' }, 400)
  const { supabase, response } = await session()
  if (!supabase) return response
  if (view === 'workspace') {
    const { data, error } = await supabase.rpc('asset_workspace')
    if (error) return reply({ error: 'ASSET_WORKSPACE_FAILED' }, 500)
    return reply(data)
  }
  // Committed outflows for the next 12 months, read through the same RPCs as the installment and recurring screens.
  const months = Array.from({ length: 12 }, (_, i) => shift(from!, i))
  const results = await Promise.all(months.map(async (m) => {
    const [installments, recurring] = await Promise.all([
      supabase.rpc('list_card_installments', { p_month: m + '-01' }),
      supabase.rpc('read_recurring_month', { p_month: m + '-01', p_home: false }),
    ])
    if (installments.error || recurring.error) return null
    return {
      month: m,
      installments: (installments.data as Installment[]).map((item) => ({
        label: item.merchant, detail: item.account_name + ' · ' + item.payment_number + '/' + item.payment_count + '회차',
        amount_minor: item.needs_review ? null : (BigInt(item.principal_minor ?? '0') + BigInt(item.fee_minor ?? '0')).toString(),
      })),
      recurring: ((recurring.data as { occurrences: Occurrence[] }).occurrences ?? [])
        .filter((item) => item.status !== 'skipped' && BigInt(item.remaining_minor) > 0n)
        .map((item) => ({ label: item.name, due_on: item.due_on, currency: item.currency, amount_minor: item.remaining_minor })),
    }
  }))
  if (results.some((item) => item === null)) return reply({ error: 'ASSET_FORECAST_FAILED' }, 500)
  return reply({ months: results })
}

const statuses: Record<string, number> = {
  LOAN_REQUEST_CONFLICT: 409, LOAN_NAME_TAKEN: 409, LOAN_NOT_FOUND: 404, REPAYMENT_ACCOUNT_INVALID: 422, INTEREST_CATEGORY_INVALID: 422,
  LOAN_PRINCIPAL_EXCEEDS_BALANCE: 422, LOAN_PAYMENT_BEFORE_BALANCE: 422, LOAN_GRACE_TOO_LONG: 422, LOAN_RATE_CHANGE_INVALID: 422,
  LOAN_CONDITIONS_VERSION_CONFLICT: 409, INVALID_INPUT: 400,
}
const rpcs = { loan: 'register_loan', payment: 'record_loan_payment', conditions: 'save_loan_conditions' } as const

export async function POST(request: NextRequest) {
  let input: Record<string, unknown>
  try { input = await request.json() } catch { return reply({ error: 'INVALID_INPUT' }, 400) }
  const action = input?.action
  if (action !== 'loan' && action !== 'payment' && action !== 'conditions') return reply({ error: 'INVALID_INPUT' }, 400)
  const body = input[action] as Record<string, unknown> | undefined
  if (!body || typeof body !== 'object' || (action !== 'conditions' && !isUuid(body.request_id))
    || (action !== 'loan' && !isUuid(body.loan_id))) return reply({ error: 'INVALID_INPUT' }, 400)
  const { supabase, response } = await session()
  if (!supabase) return response
  const { data, error } = await supabase.rpc(rpcs[action], { p: body })
  if (error) {
    const code = Object.keys(statuses).find((key) => error.message.includes(key))
    return reply({ error: code ?? 'ASSET_SAVE_FAILED' }, code ? statuses[code] : 500)
  }
  return reply(data)
}
