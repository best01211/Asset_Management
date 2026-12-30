// Terms written out from card-company pages: they must be valid, and pay what the page says for real purchases.
import assert from 'node:assert/strict'
import { benefitBook, merchantIn, placeGuide, recommend, validateTerms } from '../src/lib/card-benefits.ts'
import { cardPresets, presetDraft, presetFor } from '../src/lib/card-presets.ts'

const today = '2026-12-29'
const categories = ['대중교통', '병원', '약국', '장보기', '카페·간식', '통신비', '쇼핑', '식비', '문화생활'].map((name) => ({ id: name, name }))
const cards = [
  { id: 'hey', name: '신한카드 HeyYoung 체크', kind: 'check' },
  { id: 'learn', name: '내일배움 신용카드', kind: 'credit' },
  { id: 'army', name: '나라사랑 체크 (국민)', kind: 'check' },
]
const terms = cards.map((c) => {
  const preset = presetFor(c)
  assert.ok(preset, c.name)
  return { ...presetDraft(preset, categories), card_id: c.id, version: 1, effective_from: '2026-01-01', effective_until: null, fee_month: null, excluded: [] }
})
assert.deepEqual(cards.map((c) => presetFor(c).id), ['shinhan-heyyoung-check', 'shinhan-tomorrow-simple', 'kb-narasarang-check'])
assert.equal(presetFor({ name: '아무 카드', kind: 'credit' }), null)
for (const t of terms) assert.equal(validateTerms(t, new Set(categories.map((c) => c.id))), '', t.source)
assert.equal(cardPresets.length, 3)

// Names: spacing, case and other spellings do not matter; Latin names must stand alone.
const cu = ['CU/씨유']
assert.ok(merchantIn('CU (빼빼로)', cu) && merchantIn('에버랜드 CU', cu) && merchantIn('cu공주점', cu) && merchantIn('씨유 강남', cu))
assert.ok(!merchantIn('CUBE 문구', cu) && !merchantIn('FOCUS', cu) && !merchantIn(null, cu) && !merchantIn('CU', []))
assert.ok(merchantIn('가맹점명: 이마트 24', ['이마트24']) && merchantIn('메가커피', ['메가MGC커피/메가커피']))
assert.ok(!merchantIn('SKT 요금', ['KT']) && merchantIn('KT통신요금 자동납부', ['KT']) && merchantIn('11월 KT 통신비', ['KT']))

let n = 0
const buy = (card, date, merchant, amount, category_id = null, extra = {}) => ({ tx: 't' + String(++n).padStart(3, '0'), card_id: card, date, merchant, category_id, amount: String(amount), original: null, ...extra })
const workspace = (lines, prior = {}) => ({
  cards, categories, terms, lines, spending: [], ledger_start: '2026-01-01', statements: [], plans: [], fees: [], links: [],
  overrides: Object.entries(prior).map(([card_id, amount]) => ({ card_id, month: '2026-11', amount: String(amount), source: '앱' })),
})
const run = (card, lines, prior) => benefitBook(workspace(lines, { [card]: prior }), today).month(card, '2026-12').lines.map((e) => [e.rule, e.reason, Number(e.benefit)])

// Hey Young: 1만원 이상 1천원, a day once, a month five times, all in a 5천원 combined cap at 20만원.
assert.deepEqual(run('hey', [
  buy('hey', '2026-12-01', 'CU', 12000), buy('hey', '2026-12-01', 'GS25', 12000), buy('hey', '2026-12-02', '이마트 24', 9900),
  buy('hey', '2026-12-02', '메가커피', 10000), buy('hey', '2026-12-03', '식당', 50000), buy('hey', '2026-12-04', '아마존', 50000, null, { overseas: true }),
], 250000), [
  ['편의점', 'eligible', 1000], ['편의점', 'count', 0], ['편의점', 'min_purchase', 0], ['카페', 'eligible', 1000], ['', 'category', 0], ['해외 결제', 'eligible', 600],
])
assert.deepEqual(run('hey', [
  buy('hey', '2026-12-01', '11월 교통비', 80000, '대중교통'), buy('hey', '2026-12-02', 'KT통신요금 자동납부', 60000), buy('hey', '2026-12-03', '다이소', 20000),
], 250000), [['대중교통', 'eligible', 3000], ['이동통신 자동납부', 'eligible', 2000], ['생활 가맹점', 'cap', 0]])
// Under 20만원 only the overseas benefit is left, and it is not in the combined cap.
assert.deepEqual(run('hey', [buy('hey', '2026-12-01', 'CU', 12000), buy('hey', '2026-12-02', '해외', 100000, null, { overseas: true })], 100000),
  [['편의점', 'prior_spend', 0], ['해외 결제', 'eligible', 1200]])
// Snacks bought at the cinema are not a booking.
assert.deepEqual(run('hey', [buy('hey', '2026-12-01', 'CGV 스낵', 25000), buy('hey', '2026-12-02', 'CGV', 25000)], 250000), [['', 'category', 0], ['CGV 영화', 'eligible', 5000]])

// Simple: the change under 1천원 comes before 0.5%, ten times a month, then 0.5%.
const coins = Array.from({ length: 11 }, (_, i) => buy('learn', '2026-12-' + String(i + 1).padStart(2, '0'), '병원', 21900, '병원'))
const coined = run('learn', coins, 0)
assert.ok(coined.slice(0, 10).every((e) => e[0] === '잔돈 할인' && e[2] === 900))
assert.deepEqual(coined[10], ['모든 가맹점', 'eligible', 109])
assert.deepEqual(run('learn', [
  buy('learn', '2026-12-01', '편의점', 5000), buy('learn', '2026-12-02', '약국', 20000, '약국'), buy('learn', '2026-12-03', '11월 KT 통신비', 60000, '통신비'),
  buy('learn', '2026-12-04', '메가박스', 20000), buy('learn', '2026-12-05', '노트북', 900000, '쇼핑', { installment: true }),
], 100000), [
  ['모든 가맹점', 'eligible', 25], ['모든 가맹점', 'eligible', 100], ['이동통신 자동이체', 'eligible', 600], ['모든 가맹점', 'eligible', 100], ['모든 가맹점', 'installment', 0],
])
// The two cinema amounts share a day and a month of counts, and need 30만원 last month.
const films = [1, 1, 2, 3, 4, 5, 6].map((d, i) => buy('learn', '2026-12-0' + d, 'CGV', i === 2 ? 10000 : 20000))
assert.deepEqual(run('learn', films, 300000).map((e) => e[2]), [3000, 100, 1500, 3000, 3000, 3000, 100])
// Twelve times a calendar year: November and earlier count too.
const year = []
for (const m of ['09', '10', '11']) for (let d = 1; d <= 5; d++) year.push(buy('learn', `2026-${m}-0${d}`, 'CGV', 20000), buy('learn', `2026-${m}-2${d}`, '식당', 400000))
year.push(buy('learn', '2026-08-01', '식당', 400000), buy('learn', '2026-12-01', 'CGV', 20000))
const booked = benefitBook(workspace(year), today)
assert.equal(booked.month('learn', '2026-11').lines.filter((e) => e.benefit === 3000n).length, 2)
assert.equal(booked.month('learn', '2026-12').lines[0].benefit, 100n)

// 나라사랑: rates with a cap per purchase, inside the combined cap.
assert.deepEqual(run('army', [
  buy('army', '2026-12-01', '스타벅스', 30000), buy('army', '2026-12-02', 'CGV', 15000), buy('army', '2026-12-03', '에버랜드 중국집', 34200),
  buy('army', '2026-12-04', '11월 교통비', 60000, '대중교통'), buy('army', '2026-12-05', '교보문고 핫트랙스', 30000),
], 300000), [['스타벅스', 'eligible', 4000], ['CGV 영화', 'eligible', 5250], ['', 'category', 0], ['대중교통', 'eligible', 10000], ['', 'category', 0]])

// Which card where: places that share a card and a rule are one row, with this month's count.
const ws = workspace([
  buy('hey', '2026-12-05', 'CU', 12000), buy('hey', '2026-12-06', 'GS25', 12000), buy('learn', '2026-12-07', '강남성모정형외과', 31500, '병원'),
], { hey: 250000, learn: 100000, army: 50000 })
const guide = placeGuide(ws, today)
const store = guide.places.find((p) => p.names.includes('CU'))
assert.equal(store.pick.card.id, 'hey')
assert.ok(store.names.includes('GS25') && store.names.includes('이마트24'))
assert.deepEqual([store.pick.benefit, store.pick.times], [1000n, { left: 3, of: 5, per: '월' }])
assert.equal(guide.places.find((p) => p.names.includes('병원')).pick.card.id, 'learn')
assert.equal(guide.rest.card.id, 'learn')
assert.ok(guide.waiting.every((p) => p.pick.benefit === 0n && p.pick.reason === 'prior_spend'))
assert.ok(guide.waiting.some((p) => p.names.includes('아웃백')))
// Typing the merchant is enough.
const typed = recommend(ws, { category_id: null, merchant: 'gs 25', amount: 11000n, date: today }, today)
assert.deepEqual([typed[0].card.id, typed[0].rule], ['hey', '편의점'])
console.log('card preset tests passed')
