import type { CategoryOption } from './category-catalog'

export const activityTypes = ['balance_check', 'card_payment', 'own_transfer', 'purchase_refund'] as const
export type ActivityType = typeof activityTypes[number]

export type ActivityAccount = {
  id: string
  name: string
  kind: 'asset' | 'liability'
  active: boolean
  opening_effective_at: string | null
}
export type BalanceCheck = {
  id: string
  account_name: string
  observed_at: string
  actual_minor: string
  ledger_minor: string
  difference_minor: string
  adjustment_transaction_id: string | null
}
/** The latest balance a bank notification reported for an account, next to the ledger balance at that minute. */
export type BankBalanceCheck = {
  account_id: string
  account_name: string
  /** Missing before the balance reconciliation migration; bank accounts are assets. */
  account_kind?: 'asset' | 'liability'
  bank_movement_id: string
  observed_at: string
  reported_minor: string
  /** Null when the account has no opening balance before that time. */
  ledger_minor: string | null
  difference_minor: string | null
  /** Deposits and withdrawals up to then that still wait for review, so are not in the ledger yet. */
  waiting_count: number
  /** While the balances differ, the first notification after the last one that matched the ledger. */
  first_difference_at?: string | null
}
export type RefundPurchase = {
  id: string
  merchant: string
  amount_minor: string
  occurred_at: string
  remaining_minor: string
  reversal_id: string | null
  reversal_reason: string | null
  has_refunds: boolean
  allocations: { category_id: string; name: string; amount_minor: string }[]
}
export type AccountActivity = {
  accounts: ActivityAccount[]
  checks: BalanceCheck[]
  bank_checks: BankBalanceCheck[]
  purchase: RefundPurchase | null
  categories: CategoryOption[]
  /** Income categories for a missing deposit; empty when they could not be read. */
  income_categories: CategoryOption[]
}

/** The Seoul wall-clock minute of a moment, for a date-time input. */
export const seoulInput = (milliseconds: number) => new Date(milliseconds + 9 * 3_600_000).toISOString().slice(0, 16)

/**
 * What a transaction missing from the ledger probably was: the difference's amount, in the direction that closes it
 * (a lower bank balance on an account is a missing withdrawal), at the minute before the notification where the
 * difference first appeared.
 */
export function missingGuess(check: Pick<BankBalanceCheck, 'difference_minor' | 'account_kind' | 'first_difference_at' | 'observed_at'>) {
  const difference = BigInt(check.difference_minor ?? '0')
  const lower = difference < 0n
  const direction: 'expense' | 'income' = (check.account_kind === 'liability') === lower ? 'income' : 'expense'
  const first = check.first_difference_at ?? check.observed_at
  const minute = Math.floor(Date.parse(first) / 60_000) * 60_000
  return { direction, amount: (lower ? -difference : difference).toString(), at: seoulInput(minute - 60_000), first }
}
