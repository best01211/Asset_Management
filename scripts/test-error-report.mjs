import assert from 'node:assert/strict'
import { isSkippedTransition, reportClientError } from '../src/lib/error-report.ts'

const skipped = new DOMException('Transition was skipped. New ViewTransition started', 'AbortError')
const stopped = new DOMException('The operation was aborted.', 'AbortError')

// Only an animation dropped for the next one is ignored; other aborts and other transition errors are real.
assert.equal(isSkippedTransition(skipped), true)
assert.equal(isSkippedTransition(stopped), false)
assert.equal(isSkippedTransition(new DOMException('Duplicate view-transition-name', 'InvalidStateError')), false)
assert.equal(isSkippedTransition(new Error('Transition was skipped')), false)
assert.equal(isSkippedTransition('AbortError: Transition was skipped'), false)
assert.equal(isSkippedTransition(null), false)

// Skipped animations are not sent and do not use up the 5 reports of a page load.
const sent = []
globalThis.window = { location: { pathname: '/transactions' } }
globalThis.fetch = async (_url, init) => { sent.push(JSON.parse(init.body)) }
for (let i = 0; i < 10; i += 1) reportClientError('window', skipped)
assert.equal(sent.length, 0)
reportClientError('window', stopped)
assert.deepEqual(sent, [{ source: 'window', message: 'AbortError: The operation was aborted.', path: '/transactions' }])
for (let i = 0; i < 10; i += 1) reportClientError('window', new Error('broken'))
assert.equal(sent.length, 5)
console.log('error report tests passed')
