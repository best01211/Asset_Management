import { NextRequest, NextResponse } from 'next/server'
import { activityTypes } from '@/lib/account-activity'
import type { CategoryOption } from '@/lib/category-catalog'
import { createClient } from '@/lib/supabase/server'
import { approveExpense, isUuid } from '@/lib/supabase/pending-expenses'
import { purchaseOptions } from '@/lib/supabase/purchase-options'

const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/

type IncomeCategoryRow = { id: string; name: string; sort_order: number; group: { name: string; sort_order: number } | null }

function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

async function authorize() {
  const supabase = await createClient()
  if (!supabase) return { response: reply({ error: 'SUPABASE_NOT_CONFIGURED' }, 503) }
  const { data, error } = await supabase.auth.getUser()
  if (error || !data.user) return { response: reply({ error: 'UNAUTHORIZED' }, 401) }
  return { supabase, userId: data.user.id }
}

export async function GET(request: NextRequest) {
  const purchaseId = request.nextUrl.searchParams.get('purchase_id')
  if (purchaseId !== null && !isUuid(purchaseId)) return reply({ error: 'INVALID_INPUT' }, 400)
  const { supabase, userId, response } = await authorize()
  if (!supabase) return response

  const [accounts, checks, bankChecks, purchase, options, incomeCategories] = await Promise.all([
    supabase.rpc('list_account_balances'),
    supabase.rpc('list_account_balance_checks', { p_limit: 30 }),
    supabase.rpc('list_bank_balance_checks'),
    purchaseId === null ? { data: null, error: null }
      : supabase.rpc('get_purchase_refund_details', { p_transaction_id: purchaseId }),
    purchaseOptions(supabase, userId),
    supabase.from('categories').select('id,name,sort_order,group:category_groups!categories_same_type_group(name,sort_order)')
      .eq('user_id', userId).eq('transaction_type', 'income').eq('is_active', true).returns<IncomeCategoryRow[]>(),
  ])
  if (accounts.error || checks.error || purchase.error || !options) return reply({ error: 'ACCOUNT_ACTIVITY_LIST_FAILED' }, 500)
  if (purchaseId !== null && !purchase.data) return reply({ error: 'ORIGINAL_PURCHASE_NOT_FOUND' }, 404)
  // Bank-reported balances and income categories are extra: without them the page still works, so a failure there
  // leaves the list empty.
  const income: CategoryOption[] = incomeCategories.error ? [] : (incomeCategories.data ?? []).map((row) => ({
    id: row.id, name: row.name, sort_order: row.sort_order, group: row.group?.name, group_order: row.group?.sort_order,
  }))
  return reply({
    accounts: accounts.data, checks: checks.data, bank_checks: bankChecks.error ? [] : bankChecks.data ?? [],
    purchase: purchase.data, categories: options.categories, income_categories: income,
  })
}

const errors: Record<string, number> = {
  ACCOUNT_NOT_FOUND: 404,
  ORIGINAL_PURCHASE_NOT_FOUND: 404,
  BALANCE_CHECK_REQUEST_CONFLICT: 409,
  MOVEMENT_REQUEST_CONFLICT: 409,
  OPENING_BALANCE_REQUIRED: 422,
  REFUND_BEFORE_PURCHASE: 422,
  REFUND_EXCEEDS_REMAINING: 422,
  REFUND_CATEGORY_UNSUPPORTED: 422,
  PURCHASE_ALREADY_REVERSED: 409,
  PURCHASE_HAS_REFUNDS: 409,
  ORIGINAL_TRANSFER_NOT_FOUND: 404,
  TRANSFER_ALREADY_REVERSED: 409,
  TRANSFER_HAS_FEE: 409,
  TRANSFER_LINKED_TO_GOAL: 409,
  CARD_PAYMENT_ON_STATEMENT: 409,
  MOVEMENT_ACCOUNT_MISMATCH: 422,
  FEE_CATEGORY_INVALID: 422,
  BALANCE_CHECK_NOT_FOUND: 404,
  BALANCE_CHECK_STALE: 409,
  NO_BALANCE_DIFFERENCE: 422,
  ADJUSTMENT_AMOUNT_OUT_OF_RANGE: 422,
  BANK_MOVEMENT_NOT_FOUND: 404,
  BANK_MOVEMENTS_WAITING: 409,
  TRANSACTION_NOT_FOUND: 404,
  TRANSACTION_NOT_RETIMABLE: 422,
  TRANSACTION_ALREADY_REVERSED: 409,
  SAME_OCCURRED_AT: 422,
  IDEMPOTENCY_KEY_REUSED: 409,
  CATEGORY_UNAVAILABLE: 422,
  ACCOUNT_CATEGORY_MISMATCH: 422,
  CARD_ACCOUNT_MISMATCH: 422,
}

function rpcError(error: { message: string; code: string }) {
  if (Object.hasOwn(errors, error.message)) return reply({ error: error.message }, errors[error.message])
  if (error.code.startsWith('22')) return reply({ error: 'INVALID_INPUT' }, 400)
  return reply({ error: 'ACCOUNT_ACTIVITY_WRITE_FAILED' }, 500)
}

export async function POST(request: NextRequest) {
  let body: unknown
  try { body = await request.json() } catch { return reply({ error: 'INVALID_JSON' }, 400) }
  const input = body as Record<string, unknown> | null
  if (input?.kind === 'purchase_reversal') {
    if (!isUuid(input.original_purchase_id) || typeof input.reason !== 'string'
      || !input.reason.trim() || input.reason.trim().length > 200) return reply({ error: 'INVALID_INPUT' }, 400)
    const { supabase, response } = await authorize()
    if (!supabase) return response
    const { data, error } = await supabase.rpc('reverse_confirmed_purchase', {
      p_purchase_id: input.original_purchase_id, p_reason: input.reason.trim(),
    })
    return error ? rpcError(error) : reply(data)
  }
  if (input?.kind === 'transfer_reversal') {
    if (!isUuid(input.original_transfer_id) || typeof input.reason !== 'string'
      || !input.reason.trim() || input.reason.trim().length > 200) return reply({ error: 'INVALID_INPUT' }, 400)
    const { supabase, response } = await authorize()
    if (!supabase) return response
    const { data, error } = await supabase.rpc('reverse_own_transfer', {
      p_transfer_id: input.original_transfer_id, p_reason: input.reason.trim(),
    })
    return error ? rpcError(error) : reply(data)
  }
  if (input?.kind === 'transaction_retiming') {
    // Moves a confirmed purchase, transfer or card payment to a new date and time; everything else stays the same.
    if (!isUuid(input.transaction_id) || !isUuid(input.request_id)
      || typeof input.at !== 'string' || !timestamp.test(input.at) || !Number.isFinite(Date.parse(input.at))
      || typeof input.reason !== 'string' || !input.reason.trim() || input.reason.trim().length > 200) {
      return reply({ error: 'INVALID_INPUT' }, 400)
    }
    const { supabase, response } = await authorize()
    if (!supabase) return response
    const { data, error } = await supabase.rpc('retime_transaction', {
      p_transaction_id: input.transaction_id, p_occurred_at: input.at, p_reason: input.reason.trim(), p_idempotency_key: input.request_id,
    })
    return error ? rpcError(error) : reply(data)
  }
  if (input?.kind === 'bank_balance_adjustment') {
    // Settles the difference between an account's latest bank-reported balance and the ledger as one adjustment.
    if (!isUuid(input.bank_movement_id) || !isUuid(input.request_id) || typeof input.expected_difference_minor !== 'string'
      || !/^-?[1-9]\d{0,18}$/.test(input.expected_difference_minor)) return reply({ error: 'INVALID_INPUT' }, 400)
    const { supabase, response } = await authorize()
    if (!supabase) return response
    const { data, error } = await supabase.rpc('record_bank_balance_adjustment', {
      p_bank_movement_id: input.bank_movement_id, p_expected_difference_minor: input.expected_difference_minor,
      p_request_id: input.request_id,
    })
    return error ? rpcError(error) : reply(data)
  }
  if (input?.kind === 'missing_expense' || input?.kind === 'missing_income') return recordMissing(input)
  if (input?.kind === 'balance_adjustment') {
    if (!isUuid(input.balance_check_id)) return reply({ error: 'INVALID_INPUT' }, 400)
    const { supabase, response } = await authorize()
    if (!supabase) return response
    const { data, error } = await supabase.rpc('approve_balance_adjustment', { p_balance_check_id: input.balance_check_id })
    return error ? rpcError(error) : reply(data)
  }
  if (!input || !activityTypes.some((type) => type === input.kind) || !isUuid(input.request_id)
    || typeof input.at !== 'string' || !timestamp.test(input.at) || !Number.isFinite(Date.parse(input.at))
    || typeof input.amount_minor !== 'string' || !/^(?:0|-?[1-9]\d{0,18})$/.test(input.amount_minor)) {
    return reply({ error: 'INVALID_INPUT' }, 400)
  }
  const amount = BigInt(input.amount_minor)
  const check = input.kind === 'balance_check'
  if (amount > 9223372036854775807n || amount < -9223372036854775808n
    || (check ? !isUuid(input.account_id) : amount <= 0n)
    || (input.kind === 'purchase_refund' && !isUuid(input.original_purchase_id))
    || (!check && input.kind !== 'purchase_refund' && (!isUuid(input.from_account_id) || !isUuid(input.to_account_id)))) {
    return reply({ error: 'INVALID_INPUT' }, 400)
  }
  const fee = input.fee_minor ?? '0'
  const feeCategory = input.fee_category_id ?? null
  if (input.kind === 'own_transfer' && (typeof fee !== 'string' || !/^(?:0|[1-9]\d{0,18})$/.test(fee)
    || BigInt(fee) > 9223372036854775807n || (fee === '0' ? feeCategory !== null : !isUuid(feeCategory)))) {
    return reply({ error: 'INVALID_INPUT' }, 400)
  }

  const { supabase, response } = await authorize()
  if (!supabase) return response
  const { data, error } = check
    ? await supabase.rpc('record_account_balance_check', {
      p_account_id: input.account_id, p_actual_minor: input.amount_minor, p_observed_at: input.at, p_request_id: input.request_id,
    })
    : input.kind === 'own_transfer' ? await supabase.rpc('post_own_transfer_with_fee', {
      p_amount_minor: input.amount_minor, p_occurred_at: input.at, p_request_id: input.request_id,
      p_from_account_id: input.from_account_id, p_to_account_id: input.to_account_id,
      p_fee_minor: fee, p_fee_category_id: feeCategory,
    }) : await supabase.rpc('post_account_movement', {
      p_kind: input.kind, p_amount_minor: input.amount_minor, p_occurred_at: input.at, p_request_id: input.request_id,
      p_from_account_id: input.kind === 'purchase_refund' ? null : input.from_account_id,
      p_to_account_id: input.kind === 'purchase_refund' ? null : input.to_account_id,
      p_original_purchase_id: input.kind === 'purchase_refund' ? input.original_purchase_id : null,
    })
  return error ? rpcError(error) : reply(data)
}

const incomeErrors: Record<string, number> = {
  INCOME_REQUEST_CONFLICT: 409, INCOME_ACCOUNT_INVALID: 422, INCOME_CATEGORY_INVALID: 422, INCOME_CATEGORY_DIVIDEND: 422,
}

/**
 * A transaction the bank saw but the ledger is missing, entered from the balance comparison. A withdrawal is recorded
 * the way a purchase entered by hand is, then confirmed at once; a deposit the way income is.
 */
async function recordMissing(input: Record<string, unknown>) {
  const amount = typeof input.amount_minor === 'string' && /^[1-9]\d{0,15}$/.test(input.amount_minor) ? Number(input.amount_minor) : 0
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!Number.isSafeInteger(amount) || amount <= 0 || !isUuid(input.request_id) || !isUuid(input.account_id) || !isUuid(input.category_id)
    || typeof input.at !== 'string' || !timestamp.test(input.at) || !Number.isFinite(Date.parse(input.at))
    || (input.kind === 'missing_expense' ? !name || name.length > 100 || !isUuid(input.approval_key) : name.length > 100)) {
    return reply({ error: 'INVALID_INPUT' }, 400)
  }
  const { supabase, response } = await authorize()
  if (!supabase) return response
  if (input.kind === 'missing_income') {
    const { data, error } = await supabase.rpc('record_income', { p: {
      request_id: input.request_id, category_id: input.category_id, account_id: input.account_id,
      amount_minor: String(amount), received_at: input.at, payer: name, memo: '',
    } })
    if (!error) return reply(data)
    const code = Object.keys(incomeErrors).find((key) => error.message.includes(key))
    return code ? reply({ error: code }, incomeErrors[code]) : rpcError(error)
  }
  const created = await supabase.rpc('create_manual_pending_expense', {
    p_merchant: name, p_amount_minor: amount, p_occurred_at: input.at, p_payment_method: 'debit_card',
    p_payment_account_id: input.account_id, p_category_id: input.category_id, p_request_id: input.request_id, p_card_id: null,
  })
  if (created.error?.message === 'MANUAL_REQUEST_CONFLICT') return reply({ error: 'MOVEMENT_REQUEST_CONFLICT' }, 409)
  if (created.error) return rpcError(created.error)
  const pendingId = created.data.pending_transaction_id as string
  const { data: pending, error } = await supabase.from('pending_transactions').select('version,status,confirmed_transaction_id')
    .eq('id', pendingId).maybeSingle<{ version: number; status: string; confirmed_transaction_id: string | null }>()
  if (error || !pending) return reply({ error: 'ACCOUNT_ACTIVITY_WRITE_FAILED' }, 500)
  // A retry of a withdrawal already confirmed returns it.
  if (pending.status === 'confirmed') return reply({ transaction_id: pending.confirmed_transaction_id, replayed: true })
  const approved = await approveExpense(supabase, pendingId, { expected_version: pending.version, idempotency_key: input.approval_key as string })
  // Saved but not confirmed: it waits in the transaction review instead.
  if (approved.status !== 200) return reply({ error: 'MISSING_EXPENSE_NOT_CONFIRMED', pending_transaction_id: pendingId }, 409)
  return reply(approved.body)
}
