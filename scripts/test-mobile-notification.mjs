import assert from 'node:assert/strict'
import { readNotification, startingCategory } from '../src/lib/mobile-notification.ts'

const id = '1a2ebf42-2e6d-46b2-913a-a0f9dac37b41'
const other = '0ee41669-4a69-41d0-9bce-ea45cbdcf3c4'
const event = { device_event_id: 'event-1', source_package: 'com.example.card', received_at: '2026-12-29T03:00:00Z' }
const parsed = { merchant: ' 스타벅스 ', amount_minor: 4500, occurred_at: '2026-12-29T12:00:00+09:00' }
const movement = { account_id: id, direction: 'out', amount_minor: 1000, occurred_at: '2026-12-29T12:00:00+09:00', balance_minor: -5 }
const content = (extra) => readNotification({ ...event, ...extra }).content

// A payment with its card, and a bank movement, go through.
assert.deepEqual(readNotification({ ...event, parsed, card_id: id }), {
  event: { deviceEventId: 'event-1', sourcePackage: 'com.example.card', receivedAt: '2026-12-29T03:00:00Z' },
  content: { kind: 'payment', payment: { ...parsed, merchant: '스타벅스' }, cardId: id },
})
assert.deepEqual(content({ movement }), { kind: 'movement', movement })
// What the phone could not read keeps its code.
assert.deepEqual(content({ failure: 'ambiguous_payment' }), { kind: 'failed', code: 'ambiguous_payment' })
assert.deepEqual(content({ parsed }), { kind: 'failed', code: 'ambiguous_payment' })

// Details that cannot be used become a failed event, not a refusal: the phone would lose the notification.
assert.deepEqual(content({ parsed, card_id: 'card' }), { kind: 'failed', code: 'ambiguous_payment' })
for (const bad of [{ merchant: 'x'.repeat(201) }, { merchant: ' ' }, { amount_minor: 0 }, { amount_minor: 1.5 }, { occurred_at: '12/29 12:00' }]) {
  assert.deepEqual(content({ parsed: { ...parsed, ...bad }, card_id: id }), { kind: 'failed', code: 'missing_fields' })
}
for (const bad of [{ account_id: null }, { direction: 'both' }, { counterparty: 'x'.repeat(201) }, { balance_minor: 0.5 }]) {
  assert.deepEqual(content({ movement: { ...movement, ...bad } }), { kind: 'failed', code: 'missing_fields' })
}
assert.deepEqual(content({ movement, parsed }), { kind: 'failed', code: 'missing_fields' })
assert.deepEqual(content({ failure: 'something_new' }), { kind: 'failed', code: 'unrecognized_format' })
assert.deepEqual(content({}), { kind: 'failed', code: 'unrecognized_format' })

// Without the event's own name there is nothing to store.
for (const bad of [{ device_event_id: ' ' }, { device_event_id: 'x'.repeat(201) }, { source_package: '' }, { received_at: 'now' }]) {
  assert.equal(readNotification({ ...event, parsed, card_id: id, ...bad }), null)
}
assert.equal(readNotification(null), null)
assert.equal(readNotification('text'), null)

// A rule or the shop's own history decides the category; anything else falls back by name, in order.
const categories = [{ id: 'etc', name: '기타 지출' }, { id: 'none', name: '미분류' }]
assert.equal(startingCategory({ category_id: other, source: 'merchant_rule' }, categories), other)
assert.equal(startingCategory({ category_id: other, source: 'confirmed_history' }, categories), other)
assert.equal(startingCategory({ category_id: other, source: 'unclassified' }, categories), 'none')
assert.equal(startingCategory({ category_id: null, source: 'unclassified' }, [categories[0]]), 'etc')
assert.equal(startingCategory(null, categories), 'none')
assert.equal(startingCategory(null, null), null)
console.log('mobile notification tests passed')
