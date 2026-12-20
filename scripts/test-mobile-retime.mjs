import assert from 'node:assert/strict'
import { parseRetime, retimeError } from '../src/lib/mobile-retime.ts'

const now = Date.parse('2026-12-21T12:00:00+09:00')
const id = '1a2ebf42-2e6d-46b2-913a-a0f9dac37b41'
const key = '0ee41669-4a69-41d0-9bce-ea45cbdcf3c4'
const body = (extra) => ({ transaction_id: id, at: '2026-12-14T18:03:00+09:00', reason: ' 은행 알림으로 실제 시각 확인 ', request_id: key, ...extra })

// A filled-in request goes through with the reason trimmed and the time as sent.
assert.deepEqual(parseRetime(body(), now), { transactionId: id, at: '2026-12-14T18:03:00+09:00', reason: '은행 알림으로 실제 시각 확인', requestId: key })
// UTC and fractional seconds are fine.
assert.equal(parseRetime(body({ at: '2026-12-14T09:03:00.5Z' }), now).at, '2026-12-14T09:03:00.5Z')
// Up to now is allowed; later is not.
assert.ok(parseRetime(body({ at: '2026-12-21T12:00:00+09:00' }), now))
assert.equal(parseRetime(body({ at: '2026-12-21T12:01:00+09:00' }), now), null)
// A time without an offset, a date alone or an impossible date is refused.
assert.equal(parseRetime(body({ at: '2026-12-14T18:03:00' }), now), null)
assert.equal(parseRetime(body({ at: '2026-12-14' }), now), null)
assert.equal(parseRetime(body({ at: '2026-13-40T18:03:00+09:00' }), now), null)
// Ids must be uuids, the reason 1 to 200 characters after trimming.
assert.equal(parseRetime(body({ transaction_id: 'abc' }), now), null)
assert.equal(parseRetime(body({ request_id: undefined }), now), null)
assert.equal(parseRetime(body({ reason: '   ' }), now), null)
assert.equal(parseRetime(body({ reason: 'x'.repeat(201) }), now), null)
assert.ok(parseRetime(body({ reason: 'x'.repeat(200) }), now))
assert.equal(parseRetime(body({ reason: 3 }), now), null)
assert.equal(parseRetime(null, now), null)
assert.equal(parseRetime('text', now), null)

// The function's refusals keep their own code; unknown failures do not leak database messages.
assert.deepEqual(retimeError({ message: 'TRANSACTION_ALREADY_REVERSED', code: '23505' }), { error: 'TRANSACTION_ALREADY_REVERSED', status: 409 })
assert.deepEqual(retimeError({ message: 'SAME_OCCURRED_AT', code: '22023' }), { error: 'SAME_OCCURRED_AT', status: 422 })
assert.deepEqual(retimeError({ message: 'TRANSACTION_NOT_FOUND', code: 'P0002' }), { error: 'TRANSACTION_NOT_FOUND', status: 404 })
assert.deepEqual(retimeError({ message: 'CARD_PAYMENT_ON_STATEMENT', code: '23514' }), { error: 'CARD_PAYMENT_ON_STATEMENT', status: 409 })
assert.deepEqual(retimeError({ message: 'AUTH_REQUIRED', code: '28000' }), { error: 'UNAUTHORIZED', status: 401 })
assert.deepEqual(retimeError({ message: 'invalid input syntax for type uuid', code: '22P02' }), { error: 'INVALID_INPUT', status: 400 })
assert.deepEqual(retimeError({ message: 'relation does not exist', code: '42P01' }), { error: 'RETIME_FAILED', status: 500 })
// A code that is not one of ours, even if it looks like one, is not passed through.
assert.deepEqual(retimeError({ message: 'toString', code: 'XX000' }), { error: 'RETIME_FAILED', status: 500 })
console.log('mobile retime tests passed')
