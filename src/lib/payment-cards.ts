/** A card is stored apart from accounts. A check card spends from an asset account, and one
 * account can carry several check cards. A credit card owns its liability account (same id) and
 * names the asset account its bill is paid from. */
export type CardKind = 'check' | 'credit'
export type PaymentCard = {
  id: string
  name: string
  kind: CardKind
  account_id: string
  settlement_account_id: string | null
  active: boolean
  /** The same product on CardGorilla and its card image, when the user linked one (web only). */
  gorilla_id?: number | null
  image_url?: string | null
}

export const cardKindLabels: Record<CardKind, string> = { check: '체크카드', credit: '신용카드' }

/** The payment method a purchase with this card is recorded with. */
export const cardPaymentMethod = (card: Pick<PaymentCard, 'kind'>) => (card.kind === 'credit' ? 'credit_card' : 'debit_card')

export const cardColumns = 'id,name,kind,account_id,settlement_account_id,active'
/** The web card list also shows the CardGorilla link and image. */
export const cardListColumns = cardColumns + ',gorilla_id,image_url'
