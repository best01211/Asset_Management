import type { PaymentCard } from './payment-cards'

/** What a bank movement most likely was, ready to record in one tap. The user still decides. */
export type MovementSuggestion = {
  kind: 'transit_bill' | 'payback'
  action: 'expense' | 'income'
  category_id: string
  category_name: string
  card_id: string | null
  card_name: string | null
}
type Movement = { account_id: string; direction: string; counterparty: string | null; pair_id: string | null; card_purchase_id?: string | null }
type Category = { id: string; name: string }
export type MovementCard = Pick<PaymentCard, 'id' | 'name' | 'account_id'>

/**
 * A transit card's fares are paid later, in one withdrawal a month, and its benefit comes back as a deposit.
 * The withdrawal is suggested as a payment with the account's check card, when it has just one; the deposit as cash
 * back. Any other movement gets no suggestion, nor does one that may be a transfer or an already recorded purchase.
 */
export function suggestMovement(m: Movement, cards: MovementCard[], expense: Category[], income: Category[]): MovementSuggestion | null {
  if (m.pair_id || m.card_purchase_id) return null
  const party = (m.counterparty ?? '').replace(/\s/g, '')
  if (m.direction === 'out') {
    const own = cards.filter((card) => card.account_id === m.account_id)
    const category = expense.find((c) => c.name === '대중교통')
    if (!/후불교통|교통(카드)?대금/.test(party) || own.length !== 1 || !category) return null
    return { kind: 'transit_bill', action: 'expense', category_id: category.id, category_name: category.name, card_id: own[0].id, card_name: own[0].name }
  }
  const category = income.find((c) => /캐시백/.test(c.name))
  if (!/캐시백|페이백|K-?패스|모두의카드|교통.*환급/i.test(party) || !category) return null
  return { kind: 'payback', action: 'income', category_id: category.id, category_name: category.name, card_id: null, card_name: null }
}
