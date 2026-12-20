// Moving a confirmed transaction to another date and time from the Android app, by the rules of retime_transaction.
// Kept apart from the route, with no imports, so the checks can be tested with node alone.

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isUuid = (value: unknown): value is string => typeof value === 'string' && uuid.test(value)
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/

export type RetimeRequest = { transactionId: string; at: string; reason: string; requestId: string }

/** The request as retime_transaction takes it, or null when something is missing, malformed or in the future. */
export function parseRetime(input: unknown, now = Date.now()): RetimeRequest | null {
  if (!input || typeof input !== 'object') return null
  const b = input as Record<string, unknown>
  if (!isUuid(b.transaction_id) || !isUuid(b.request_id) || typeof b.at !== 'string' || !timestamp.test(b.at)) return null
  const at = Date.parse(b.at)
  if (!Number.isFinite(at) || at > now) return null
  if (typeof b.reason !== 'string') return null
  const reason = b.reason.trim()
  if (!reason || reason.length > 200) return null
  return { transactionId: b.transaction_id, at: b.at, reason, requestId: b.request_id }
}

// The refusals retime_transaction and the functions it calls can raise, with their HTTP status. The app shows each
// one as its own sentence.
const statuses: Record<string, number> = {
  TRANSACTION_NOT_FOUND: 404,
  TRANSACTION_NOT_RETIMABLE: 422,
  TRANSACTION_ALREADY_REVERSED: 409,
  SAME_OCCURRED_AT: 422,
  PURCHASE_HAS_REFUNDS: 409,
  TRANSFER_HAS_FEE: 409,
  TRANSFER_LINKED_TO_GOAL: 409,
  CARD_PAYMENT_ON_STATEMENT: 409,
  IDEMPOTENCY_KEY_REUSED: 409,
  CATEGORY_UNAVAILABLE: 422,
  ACCOUNT_CATEGORY_MISMATCH: 422,
  MOVEMENT_ACCOUNT_MISMATCH: 422,
  CARD_ACCOUNT_MISMATCH: 422,
  INVALID_INPUT: 400,
}

/** The error code and status for a failed retime_transaction call. */
export function retimeError(error: { message: string; code: string }): { error: string; status: number } {
  if (Object.hasOwn(statuses, error.message)) return { error: error.message, status: statuses[error.message] }
  if (error.code === '28000') return { error: 'UNAUTHORIZED', status: 401 }
  if (error.code.startsWith('22')) return { error: 'INVALID_INPUT', status: 400 }
  return { error: 'RETIME_FAILED', status: 500 }
}
