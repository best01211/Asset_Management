// What the Android collector sent about one bank or card app notification, and the category a payment starts with.
// Kept apart from the route, with no imports, so the checks can be tested with node alone.

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isUuid = (value: unknown): value is string => typeof value === 'string' && uuid.test(value)
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/
const failures = ['unrecognized_format', 'missing_fields', 'ambiguous_payment']

export type ParsedPayment = { merchant: string; amount_minor: number; occurred_at: string }
export type Movement = {
  account_id: string; direction: 'in' | 'out'; amount_minor: number; occurred_at: string; counterparty?: string | null
  /** The account balance the bank reported after this movement, when the notification shows it. */
  balance_minor?: number | null
}
export type NotificationEvent = { deviceEventId: string; sourcePackage: string; receivedAt: string }
export type NotificationContent =
  | { kind: 'movement'; movement: Movement }
  | { kind: 'payment'; payment: ParsedPayment; cardId: string }
  | { kind: 'failed'; code: string }

function isMovement(value: unknown): value is Movement {
  if (!value || typeof value !== 'object') return false
  const m = value as Record<string, unknown>
  return isUuid(m.account_id) && (m.direction === 'in' || m.direction === 'out')
    && typeof m.amount_minor === 'number' && Number.isSafeInteger(m.amount_minor) && m.amount_minor > 0
    && typeof m.occurred_at === 'string' && timestamp.test(m.occurred_at)
    && (m.counterparty == null || (typeof m.counterparty === 'string' && m.counterparty.length <= 200))
    && (m.balance_minor == null || (typeof m.balance_minor === 'number' && Number.isSafeInteger(m.balance_minor)))
}

function isPayment(value: unknown): value is ParsedPayment {
  if (!value || typeof value !== 'object') return false
  const p = value as Record<string, unknown>
  return typeof p.merchant === 'string' && !!p.merchant.trim() && p.merchant.trim().length <= 200
    && typeof p.amount_minor === 'number' && Number.isSafeInteger(p.amount_minor) && p.amount_minor > 0
    && typeof p.occurred_at === 'string' && timestamp.test(p.occurred_at)
}

/**
 * The event and what it says, or null when it does not even name the notification, so there is nothing to store.
 * A named event whose payment or movement cannot be used becomes a failed one: it reaches the recovery list
 * instead of being refused, because the phone cannot repair it by sending it again.
 */
export function readNotification(input: unknown): { event: NotificationEvent; content: NotificationContent } | null {
  if (!input || typeof input !== 'object') return null
  const b = input as Record<string, unknown>
  if (typeof b.device_event_id !== 'string' || !b.device_event_id.trim() || b.device_event_id.length > 200
    || typeof b.source_package !== 'string' || !b.source_package || b.source_package.length > 200
    || typeof b.received_at !== 'string' || !timestamp.test(b.received_at)) return null
  return {
    event: { deviceEventId: b.device_event_id, sourcePackage: b.source_package, receivedAt: b.received_at },
    content: readContent(b),
  }
}

function readContent(b: Record<string, unknown>): NotificationContent {
  if (b.movement != null) {
    return isMovement(b.movement) && b.parsed == null && b.card_id == null
      ? { kind: 'movement', movement: b.movement } : { kind: 'failed', code: 'missing_fields' }
  }
  if (b.parsed != null) {
    if (!isPayment(b.parsed)) return { kind: 'failed', code: 'missing_fields' }
    // No card, or not a card id: the user picks the card in the recovery list.
    return isUuid(b.card_id) ? { kind: 'payment', payment: { ...b.parsed, merchant: b.parsed.merchant.trim() }, cardId: b.card_id }
      : { kind: 'failed', code: 'ambiguous_payment' }
  }
  return { kind: 'failed', code: typeof b.failure === 'string' && failures.includes(b.failure) ? b.failure : 'unrecognized_format' }
}

/** Categories for a payment nothing is known about, in the order they are tried. */
export const fallbackCategories = ['미분류', '기타', '기타 지출']

/**
 * The category a collected payment starts with: what suggest_expense_category found from the user's merchant rule
 * or from the same shop's confirmed purchases, else the first fallback category the user has.
 */
export function startingCategory(suggestion: unknown, categories: { id: string; name: string }[] | null): string | null {
  const s = suggestion as { category_id?: unknown; source?: unknown } | null
  if (s && (s.source === 'merchant_rule' || s.source === 'confirmed_history') && isUuid(s.category_id)) return s.category_id
  return fallbackCategories.map((name) => categories?.find((row) => row.name === name)?.id).find(Boolean) ?? null
}
