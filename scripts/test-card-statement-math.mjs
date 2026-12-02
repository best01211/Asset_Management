import assert from 'node:assert/strict'
import {
  available,
  cycleDates,
  linesTotal,
  matchLines,
  paymentStatus,
  remaining,
  scheduledLines,
  verification,
} from '../src/lib/card-statements.ts'

const line = {
  date: '2026-11-03',
  merchant: '전표',
  kind: '일시불',
  original: '3000',
  amount: '3000',
  round: '',
  tx: 'p',
}
const bill = { stage: 'confirmed', due: '2026-11-25', items: [line], billed: '3000', paid: '2000' }
assert.equal(remaining(bill), 1000n)
assert.equal(paymentStatus(bill, '2026-11-20'), '부분 납부')
assert.equal(verification(bill), '일치')
assert.equal(verification({ ...bill, items: [] }), '검증 불가')
assert.equal(verification({ ...bill, items: [{ ...line, tx: '' }] }), '검토 중')
assert.equal(verification({ ...bill, billed: '4000' }), '차이 발생')
assert.equal(available({ amount: '5000', links: { a: '2000', b: '1000' } }), 2000n)
assert.equal(
  linesTotal({
    ...bill,
    items: [
      line,
      { ...line, kind: '취소·환불', amount: '-1200' },
      { ...line, kind: '청구 할인', amount: '-100' },
      { ...line, kind: '이월·조정', amount: '250' },
      { ...line, kind: '수수료·기타', amount: '50' },
    ],
  }),
  2000n,
)
assert.deepEqual(
  matchLines([line, line, { ...line, amount: '2000' }, { ...line, merchant: '다른 상호' }], [line]).map(
    (l) => l.match,
  ),
  ['일치', '중복 의심', '금액 불일치', '매칭 후보'],
)
const installments = scheduledLines(
  [{ ...line, kind: '할부' }],
  [
    {
      purchase_id: 'p',
      principal_minor: '1001',
      fee_minor: '10',
      payment_number: 1,
      payment_count: 3,
      needs_review: false,
    },
  ],
)
assert.deepEqual(
  installments.map((l) => [l.kind, l.amount, l.round]),
  [
    ['할부', '1001', '1/3'],
    ['수수료·기타', '10', '1/3'],
  ],
)
assert.equal(
  cycleDates(
    {
      cycles: [
        {
          card_id: 'a',
          month: '2026-01',
          start: '2025-12-01',
          end: '2025-12-31',
          due: '2026-01-31',
          bank_id: 'b',
        },
      ],
    },
    '2026-02',
    'a',
  ).due,
  '2026-02-28',
)
console.log('Passed statement validation, payment balances, cycles, installment fees, refunds and matching.')
