import type { NextRequest } from 'next/server'
import { financeJson, requireFinanceUser } from '@/lib/finance-api'
import { cardColumns } from '@/lib/payment-cards'
import type { PaymentCard } from '@/lib/payment-cards'
import { isUuid } from '@/lib/supabase/pending-expenses'

// The Android collector reads amount, merchant and time from a bank or card app notification and the card
// the user linked to that app. This route fills the account, payment method and category from the
// user's own data and stores the event with the same RPC as POST /api/notification-events, so retries,
// failures and the recovery list behave the same. The notification text itself is never sent.
// A deposit or withdrawal from a bank app linked to an account comes as `movement` instead: it waits in the
// bank movement review list (GET /api/mobile/bank-movements) until the user says what it was, unless it paid a
// credit card's bill from that card's settlement account: that is recorded as the card payment right away.
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/
const failures = ['unrecognized_format', 'missing_fields', 'ambiguous_payment']
const fallbackCategories = ['미분류', '기타', '기타 지출']

type Parsed = { merchant: string; amount_minor: number; occurred_at: string }
type Movement = {
  account_id: string; direction: 'in' | 'out'; amount_minor: number; occurred_at: string; counterparty?: string | null
  /** The account balance the bank reported after this movement, when the notification shows it. */
  balance_minor?: number | null
}

function movement(value: unknown): value is Movement {
  if (!value || typeof value !== 'object') return false
  const m = value as Record<string, unknown>
  return isUuid(m.account_id) && (m.direction === 'in' || m.direction === 'out')
    && typeof m.amount_minor === 'number' && Number.isSafeInteger(m.amount_minor) && m.amount_minor > 0
    && typeof m.occurred_at === 'string' && timestamp.test(m.occurred_at)
    && (m.counterparty == null || (typeof m.counterparty === 'string' && m.counterparty.length <= 200))
    && (m.balance_minor == null || (typeof m.balance_minor === 'number' && Number.isSafeInteger(m.balance_minor)))
}

function parsed(value: unknown): value is Parsed {
  if (!value || typeof value !== 'object') return false
  const p = value as Record<string, unknown>
  return typeof p.merchant === 'string' && !!p.merchant.trim() && p.merchant.trim().length <= 200
    && typeof p.amount_minor === 'number' && Number.isSafeInteger(p.amount_minor) && p.amount_minor > 0
    && typeof p.occurred_at === 'string' && timestamp.test(p.occurred_at)
}

export async function POST(request: NextRequest) {
  let b: Record<string, unknown> | null
  try { b = await request.json() } catch { return financeJson({ error: 'INVALID_JSON' }, 400) }
  if (!b || typeof b.device_event_id !== 'string' || !b.device_event_id.trim() || b.device_event_id.length > 200
    || typeof b.source_package !== 'string' || !b.source_package || b.source_package.length > 200
    || typeof b.received_at !== 'string' || !timestamp.test(b.received_at)
    || (b.card_id != null && !isUuid(b.card_id))
    || (b.movement != null && (!movement(b.movement) || b.parsed != null || b.card_id != null))
    || (b.parsed != null && !parsed(b.parsed))
    || (b.movement == null && b.parsed == null && (typeof b.failure !== 'string' || !failures.includes(b.failure)))) {
    return financeJson({ error: 'INVALID_INPUT' }, 400)
  }
  const { supabase, user, response } = await requireFinanceUser()
  if (!supabase) return response

  if (b.movement != null) {
    const m = b.movement as Movement
    const result = await supabase.rpc('ingest_bank_movement', {
      p_device_event_id: b.device_event_id, p_source_package: b.source_package, p_received_at: b.received_at,
      p_account_id: m.account_id, p_direction: m.direction, p_amount_minor: m.amount_minor,
      p_occurred_at: m.occurred_at, p_counterparty: m.counterparty?.trim().slice(0, 100) || null,
      p_balance_minor: m.balance_minor ?? null,
    })
    if (result.error?.message === 'NOTIFICATION_EVENT_CONFLICT') return financeJson({ error: result.error.message }, 409)
    // An account closed since it was linked: the event still reaches the web recovery list below.
    if (result.error?.message !== 'BANK_ACCOUNT_INVALID') {
      if (result.error?.code.startsWith('22')) return financeJson({ error: 'INVALID_INPUT' }, 400)
      if (result.error) return financeJson({ error: 'NOTIFICATION_INGESTION_FAILED' }, 500)
      return financeJson(result.data)
    }
  }

  let extraction: Record<string, unknown> = {
    status: 'failed', error_code: b.movement != null ? 'missing_fields' : b.parsed == null ? b.failure : 'missing_fields',
  }
  if (b.parsed != null && b.card_id != null) {
    const p = b.parsed as Parsed
    const merchant = p.merchant.trim()
    const [card, suggestion, fallback] = await Promise.all([
      supabase.from('payment_cards').select(cardColumns).eq('user_id', user.id).eq('id', b.card_id).maybeSingle<PaymentCard>(),
      supabase.rpc('match_merchant_category', { p_merchant: merchant }),
      supabase.from('categories').select('id,name').eq('user_id', user.id).in('name', fallbackCategories)
        .returns<{ id: string; name: string }[]>(),
    ])
    const category = (typeof suggestion.data === 'string' ? suggestion.data : null)
      ?? fallbackCategories.map((name) => fallback.data?.find((row) => row.name === name)?.id).find(Boolean) ?? null
    if (card.data?.active && category) {
      extraction = {
        status: 'parsed',
        merchant,
        amount_minor: p.amount_minor,
        occurred_at: p.occurred_at,
        payment_method: card.data.kind === 'credit' ? 'credit_card' : 'debit_card',
        payment_account_id: card.data.account_id,
        category_id: category,
        card_id: card.data.id,
      }
    } else if (!card.data?.active) {
      extraction = { status: 'failed', error_code: 'ambiguous_payment' }
    }
  } else if (b.parsed != null) {
    extraction = { status: 'failed', error_code: 'ambiguous_payment' }
  }

  const { data, error } = await supabase.rpc('ingest_notification_event', {
    p_device_event_id: b.device_event_id,
    p_source_package: b.source_package,
    p_received_at: b.received_at,
    p_extraction: extraction,
  })
  if (error?.message === 'NOTIFICATION_EVENT_CONFLICT') return financeJson({ error: error.message }, 409)
  if (error?.code.startsWith('22')) return financeJson({ error: 'INVALID_INPUT' }, 400)
  if (error) return financeJson({ error: 'NOTIFICATION_INGESTION_FAILED' }, 500)
  return financeJson(data)
}
