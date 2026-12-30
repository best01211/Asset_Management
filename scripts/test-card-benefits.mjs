import assert from 'node:assert/strict'
import {
  benefitBook,
  categoryGuide,
  lifecycle,
  performance,
  recommend,
  statementCheck,
  termsAt,
  validateTerms,
} from '../src/lib/card-benefits.ts'

const terms = (card, extra = {}) => ({
  card_id: card,
  version: 1,
  effective_from: '2026-01-01',
  effective_until: null,
  source: '약관',
  annual_fee: null,
  fee_month: null,
  excluded: [],
  tiers: [{ min_prior: '0', cap: null }],
  rules: [{ label: '기본', category_ids: [], rate_bps: 100, min_purchase: '0', cap: null }],
  ...extra,
})
const line = (tx, card, date, category, amount, original = null) => ({ tx, card_id: card, date, merchant: tx, category_id: category, amount, original })
const ws = {
  cards: [
    { id: 'a', name: 'A카드' },
    { id: 'b', name: 'B카드' },
  ],
  categories: [
    { id: 'food', name: '식비' },
    { id: 'tax', name: '세금' },
    { id: 'life', name: '생활' },
  ],
  terms: [
    terms('a', {
      excluded: ['tax'],
      tiers: [
        { min_prior: '300000', cap: '10000' },
        { min_prior: '600000', cap: '20000' },
      ],
      rules: [
        { label: '식비', category_ids: ['food'], rate_bps: 500, min_purchase: '10000', cap: '6000' },
        { label: '기본', category_ids: [], rate_bps: 100, min_purchase: '0', cap: null },
      ],
      annual_fee: '30000',
      fee_month: 12,
    }),
    terms('b'),
    terms('a', { version: 2, effective_from: '2026-12-01', effective_until: '2026-12-20', annual_fee: '30000', fee_month: 12, rules: [{ label: '식비', category_ids: ['food'], rate_bps: 1000, min_purchase: '0', cap: null }] }),
  ],
  lines: [
    line('p1', 'a', '2026-10-03', 'life', '350000'),
    line('p2', 'a', '2026-10-05', 'tax', '500000'),
    line('n1', 'a', '2026-11-02', 'food', '100000'),
    line('n2', 'a', '2026-11-03', 'food', '9000'),
    line('n3', 'a', '2026-11-04', 'food', '50000'),
    line('n4', 'a', '2026-11-05', 'life', '600000'),
    line('r1', 'a', '2026-11-06', 'food', '-50000', 'n1'),
    line('b1', 'b', '2026-11-07', 'life', '12345'),
  ],
  spending: [
    { month: '2026-09', category_id: 'food', amount: '300000' },
    { month: '2026-10', category_id: 'food', amount: '300000' },
    { month: '2026-11', category_id: 'food', amount: '300000' },
  ],
  statements: [{ id: 's1', card_id: 'a', month: '2026-12', start: '2026-11-01', end: '2026-11-30', benefit: '9000' }],
  overrides: [],
  ledger_start: '2026-09-01',
}
const today = '2026-11-20'

assert.equal(termsAt(ws.terms, 'a', '2026-12-10').version, 2)
assert.equal(termsAt(ws.terms, 'a', '2026-12-21'), null)
// Tax payments do not count toward performance.
assert.equal(performance(ws, 'a', '2026-10', ws.terms[0]).amount, 350000n)
assert.equal(performance(ws, 'a', '2026-08', ws.terms[0]).basis, 'unknown')

const nov = benefitBook(ws, today).month('a', '2026-11')
assert.equal(nov.tier, 0)
assert.equal(nov.cap, 10000n)
const by = Object.fromEntries(nov.lines.map((e) => [e.line.tx, e]))
assert.equal(by.n1.benefit, 5000n) // 5% food
// Below the food rule's 10,000원 minimum, the 1% basic rule still applies.
assert.equal(by.n2.rule, '기본')
assert.equal(by.n2.benefit, 90n)
assert.equal(by.n3.benefit, 1000n) // food rule cap 6000 reached
assert.ok(by.n3.capped)
assert.equal(by.n4.benefit, 3910n) // 1% = 6000, card tier cap 10000 leaves 3910
assert.equal(by.r1.reason, 'refund')
assert.equal(by.r1.benefit, -2500n) // half of n1 refunded
assert.equal(nov.used, 10000n)
assert.equal(nov.total, 7500n)
// November performance: 100000+9000+50000+600000-50000 = 709000 => tier 2 reached.
assert.equal(nov.current.amount, 709000n)
assert.equal(nov.achieved, 1)
assert.equal(nov.gap, null)

const oct = benefitBook(ws, today).month('a', '2026-10')
assert.equal(oct.prior.basis, 'ledger')
assert.equal(oct.tier, -1)
assert.equal(oct.lines[0].reason, 'prior_spend')

// With a card-company override the October tier is met.
const overridden = { ...ws, overrides: [{ card_id: 'a', month: '2026-09', amount: '650000', source: '카드사 앱' }] }
const octOverride = benefitBook(overridden, today).month('a', '2026-10')
assert.equal(octOverride.tier, 1)
assert.equal(octOverride.lines.find((e) => e.line.tx === 'p2').reason, 'excluded')

const picks = recommend(ws, { category_id: 'food', amount: 20000n, date: today }, today)
assert.equal(picks[0].card.id, 'b') // A's food rule and tier caps are exhausted
assert.equal(picks[0].benefit, 200n)
assert.equal(picks.find((p) => p.card.id === 'a').reason, 'cap')
const tax = recommend(ws, { category_id: 'tax', amount: 20000n, date: today }, today)
assert.equal(tax.find((p) => p.card.id === 'a').reason, 'excluded')
assert.equal(tax.find((p) => p.card.id === 'a').counts, false)

const guide = categoryGuide(ws, '2026-12', today)
assert.equal(guide[0].category.id, 'food')
assert.equal(guide[0].average, 300000n)
assert.equal(guide[0].best.card.id, 'a')

const check = statementCheck(ws, today)
assert.equal(check[0].estimate, 7500n)
assert.equal(check[0].actual, 9000n)

const life = lifecycle(ws, '2026-12', today)
const a = life.find((c) => c.card.id === 'a')
assert.equal(a.basis, '명세서 확인')
assert.ok(a.alerts.includes('12월 연회비 청구 예정'))
assert.ok(a.alerts.includes('연회비 대비 혜택 점검'))
assert.ok(a.alerts.some((x) => x.startsWith('약관 종료 D-')))

// Terms without a prior-spend threshold apply before the ledger has a full prior month.
const fresh = { ...ws, ledger_start: '2026-11-01' }
assert.equal(benefitBook(fresh, today).month('b', '2026-11').lines[0].benefit, 123n)
assert.equal(benefitBook(fresh, today).month('a', '2026-11').lines[0].reason, 'unknown_performance')

const cats = new Set(['food', 'tax', 'life'])
const valid = { ...terms('a'), version: undefined }
assert.equal(validateTerms(valid, cats), '')
assert.match(validateTerms({ ...valid, tiers: [{ min_prior: '5', cap: null }, { min_prior: '5', cap: null }] }, cats), /오름차순/)
assert.match(validateTerms({ ...valid, rules: [{ ...valid.rules[0], category_ids: ['x'] }] }, cats), /업종/)
assert.match(validateTerms({ ...valid, rules: [valid.rules[0], valid.rules[0]] }, cats), /서로 다르게/)

// Flat per-purchase discounts, tier-specific rule caps and installment/overseas exclusions.
const detail = {
  ...ws,
  cards: [{ id: 'c', name: 'C카드' }],
  terms: [
    terms('c', {
      tiers: [
        { min_prior: '0', cap: null },
        { min_prior: '500000', cap: null },
      ],
      rules: [
        { label: '커피', category_ids: ['food'], rate_bps: 0, flat: '1000', min_purchase: '3000', cap: null, tier_caps: ['2000', '5000'],
          exclude_installment: true, exclude_overseas: true },
        { label: '기본', category_ids: [], rate_bps: 100, min_purchase: '0', cap: null },
      ],
    }),
  ],
  overrides: [{ card_id: 'c', month: '2026-11', amount: '100000', source: '앱' }],
  lines: [
    line('c1', 'c', '2026-12-01', 'food', '4000'),
    line('c2', 'c', '2026-12-02', 'food', '800'),
    line('c3', 'c', '2026-12-03', 'food', '5000'),
    line('c4', 'c', '2026-12-04', 'food', '6000'),
    { ...line('c5', 'c', '2026-12-05', 'food', '200000'), installment: true },
    { ...line('c6', 'c', '2026-12-06', 'food', '9000'), overseas: true },
  ],
  ledger_start: '2026-01-01',
}
const dm = benefitBook(detail, today).month('c', '2026-12')
const byTx = Object.fromEntries(dm.lines.map((e) => [e.line.tx, e]))
assert.equal(byTx.c1.benefit, 1000n)
assert.equal(byTx.c1.how, '건당 1,000원')
// 800원 is under the flat rule's minimum, so the 1% basic rule (8원) is worth more than nothing.
assert.equal(byTx.c2.rule, '기본')
assert.equal(byTx.c2.benefit, 8n)
assert.equal(byTx.c3.benefit, 1000n)
// Tier 1 caps the flat rule at 2,000원 a month.
assert.equal(byTx.c4.reason, 'cap')
assert.equal(byTx.c4.benefit, 0n)
// Installment and overseas purchases fall back to the basic rule.
assert.equal(byTx.c5.rule, '기본')
assert.equal(byTx.c5.benefit, 2000n)
assert.equal(byTx.c6.rule, '기본')
assert.equal(byTx.c6.benefit, 90n)
// In tier 2 the flat rule's cap is 5,000원.
const rich = benefitBook({ ...detail, overrides: [{ card_id: 'c', month: '2026-11', amount: '600000', source: '앱' }] }, today).month('c', '2026-12')
assert.equal(rich.lines.find((e) => e.line.tx === 'c4').benefit, 1000n)
// When only excluded rules match, the reason says why.
const onlyFlat = { ...detail, terms: [{ ...detail.terms[0], rules: [detail.terms[0].rules[0]] }] }
const of = benefitBook(onlyFlat, today).month('c', '2026-12').lines
assert.equal(of.find((e) => e.line.tx === 'c5').reason, 'installment')
assert.equal(of.find((e) => e.line.tx === 'c6').reason, 'overseas')
const pick = recommend(onlyFlat, { category_id: 'food', amount: 9000n, date: '2026-12-10', overseas: true }, today)[0]
assert.equal(pick.reason, 'overseas')
// 9,000원 food: flat 1,000원 beats the 1% basic rule (90원), and the tier 2 cap still has room.
const richWs = { ...detail, overrides: [{ card_id: 'c', month: '2026-11', amount: '600000', source: '앱' }] }
assert.equal(recommend(richWs, { category_id: 'food', amount: 9000n, date: '2026-12-10' }, today)[0].benefit, 1000n)

const flatRule = { label: '정액', category_ids: [], rate_bps: 0, flat: '500', min_purchase: '0', cap: null }
assert.equal(validateTerms({ ...valid, rules: [flatRule] }, cats), '')
assert.match(validateTerms({ ...valid, rules: [{ ...flatRule, rate_bps: 100 }] }, cats), /건당 할인액/)
assert.match(validateTerms({ ...valid, rules: [{ ...flatRule, flat: null }] }, cats), /혜택률/)
assert.match(validateTerms({ ...valid, rules: [{ ...valid.rules[0], tier_caps: ['1', '2'] }] }, cats), /구간별/)
console.log('card benefit math ok')
