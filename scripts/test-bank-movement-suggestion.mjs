import assert from 'node:assert/strict'
import { suggestMovement } from '../src/lib/bank-movement-suggestion.ts'

const cards = [{ id: 'one', name: 'ONE 체크', account_id: 'kbank' }, { id: 'a', name: 'A', account_id: 'two' }, { id: 'b', name: 'B', account_id: 'two' }]
const expense = [{ id: 'food', name: '외식' }, { id: 'bus', name: '대중교통' }]
const income = [{ id: 'pay', name: '급여' }, { id: 'back', name: '캐시백·리워드' }]
const move = (over) => ({ account_id: 'kbank', direction: 'out', counterparty: '후불교통대금 생활통장', pair_id: null, ...over })
const suggest = (over, e = expense, i = income) => suggestMovement(move(over), cards, e, i)

const bill = suggest({})
assert.deepEqual([bill.kind, bill.action, bill.category_id, bill.card_id], ['transit_bill', 'expense', 'bus', 'one'])
assert.equal(suggest({ counterparty: '교통카드 대금' }).card_id, 'one')
assert.equal(suggest({ account_id: 'two' }), null, 'two cards: the user picks')
assert.equal(suggest({ account_id: 'none' }), null, 'no card on the account')
assert.equal(suggest({ counterparty: '스타벅스' }), null)
assert.equal(suggest({ counterparty: null }), null)
assert.equal(suggest({ pair_id: 'x' }), null, 'may be a transfer')
assert.equal(suggest({ card_purchase_id: 'x' }), null, 'already recorded')
assert.equal(suggest({}, []), null, 'no category')

for (const counterparty of ['K-패스 환급', 'K패스', '모두의카드', '체크카드 캐시백', '교통비 환급금']) {
  const back = suggest({ direction: 'in', counterparty })
  assert.deepEqual([back?.kind, back?.action, back?.category_id, back?.card_id], ['payback', 'income', 'back', null], counterparty)
}
for (const counterparty of ['국세 환급금', '홍길동', '후불교통대금', null]) assert.equal(suggest({ direction: 'in', counterparty }), null, String(counterparty))
console.log('bank movement suggestions ok')
