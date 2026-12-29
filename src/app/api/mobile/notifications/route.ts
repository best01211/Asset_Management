import type { NextRequest } from 'next/server'
import { financeJson, requireFinanceUser } from '@/lib/finance-api'
import { fallbackCategories, readNotification, startingCategory } from '@/lib/mobile-notification'
import { cardColumns } from '@/lib/payment-cards'
import type { PaymentCard } from '@/lib/payment-cards'

// The Android collector reads amount, merchant and time from a bank or card app notification and the card
// the user linked to that app. This route fills the account, payment method and category from the
// user's own data and stores the event with the same RPC as POST /api/notification-events, so retries,
// failures and the recovery list behave the same. The notification text itself is never sent.
// A deposit or withdrawal from a bank app linked to an account comes as `movement` instead: it waits in the
// bank movement review list (GET /api/mobile/bank-movements) until the user says what it was, unless it paid a
// credit card's bill from that card's settlement account: that is recorded as the card payment right away.
// A notification whose details cannot be used is stored as a failed event for the recovery list. Only a request
// that does not name the notification is refused with 400.
export async function POST(request: NextRequest) {
  let body: unknown
  try { body = await request.json() } catch { return financeJson({ error: 'INVALID_JSON' }, 400) }
  const input = readNotification(body)
  if (!input) return financeJson({ error: 'INVALID_INPUT' }, 400)
  const { event, content } = input
  const { supabase, user, response } = await requireFinanceUser()
  if (!supabase) return response

  const ingest = (extraction: Record<string, unknown>) => supabase.rpc('ingest_notification_event', {
    p_device_event_id: event.deviceEventId,
    p_source_package: event.sourcePackage,
    p_received_at: event.receivedAt,
    p_extraction: extraction,
  })
  const failed = (code: string) => ({ status: 'failed', error_code: code })

  let extraction: Record<string, unknown> = failed(content.kind === 'failed' ? content.code : 'missing_fields')
  if (content.kind === 'movement') {
    const m = content.movement
    const result = await supabase.rpc('ingest_bank_movement', {
      p_device_event_id: event.deviceEventId, p_source_package: event.sourcePackage, p_received_at: event.receivedAt,
      p_account_id: m.account_id, p_direction: m.direction, p_amount_minor: m.amount_minor,
      p_occurred_at: m.occurred_at, p_counterparty: m.counterparty?.trim().slice(0, 100) || null,
      p_balance_minor: m.balance_minor ?? null,
    })
    if (!result.error) return financeJson(result.data)
    if (result.error.message === 'NOTIFICATION_EVENT_CONFLICT') return financeJson({ error: result.error.message }, 409)
    // Values the database refuses, such as an account closed since it was linked, go to the recovery list below.
    if (!result.error.code.startsWith('22')) return financeJson({ error: 'NOTIFICATION_INGESTION_FAILED' }, 500)
  } else if (content.kind === 'payment') {
    const { payment, cardId } = content
    const [card, suggestion, fallback] = await Promise.all([
      supabase.from('payment_cards').select(cardColumns).eq('user_id', user.id).eq('id', cardId).maybeSingle<PaymentCard>(),
      supabase.rpc('suggest_expense_category', { p_merchant: payment.merchant }),
      supabase.from('categories').select('id,name').eq('user_id', user.id).in('name', fallbackCategories)
        .returns<{ id: string; name: string }[]>(),
    ])
    const category = startingCategory(suggestion.data, fallback.data)
    if (!card.data?.active) {
      extraction = failed('ambiguous_payment')
    } else if (category) {
      extraction = {
        status: 'parsed',
        merchant: payment.merchant,
        amount_minor: payment.amount_minor,
        occurred_at: payment.occurred_at,
        payment_method: card.data.kind === 'credit' ? 'credit_card' : 'debit_card',
        payment_account_id: card.data.account_id,
        category_id: category,
        card_id: card.data.id,
      }
    }
  }

  let { data, error } = await ingest(extraction)
  // The database refused the payment's values and stored nothing: keep the event itself for the recovery list.
  if (error?.code.startsWith('22') && extraction.status === 'parsed') ({ data, error } = await ingest(failed('missing_fields')))
  if (error?.message === 'NOTIFICATION_EVENT_CONFLICT') return financeJson({ error: error.message }, 409)
  if (error?.code.startsWith('22')) return financeJson({ error: 'INVALID_INPUT' }, 400)
  if (error) return financeJson({ error: 'NOTIFICATION_INGESTION_FAILED' }, 500)
  return financeJson(data)
}
