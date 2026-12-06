import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
// The library imports siblings without an extension, as Next.js does; resolve them to .ts here.
registerHooks({
  resolve(specifier, context, next) {
    try { return next(specifier, context) } catch (error) {
      if (specifier.startsWith('.')) return next(specifier + '.ts', context)
      throw error
    }
  },
})
const { buildReport, cleanBenefits, draftTerms, parseCardPage, parseSitemap } = await import('../src/lib/card-catalog.ts')

// Sitemap: only card detail pages, with ISO last-modified times.
const xml = `<urlset><url><loc>https://www.card-gorilla.com/card/detail/1</loc><lastmod>2026-06-15T17:31:44+09:00</lastmod></url>
<url><loc>https://www.card-gorilla.com/card/detail/2885</loc></url><url><loc>https://www.card-gorilla.com/home</loc></url></urlset>`
assert.deepEqual(parseSitemap(xml), [{ card_id: 1, lastmod: '2026-06-15T08:31:44.000Z' }, { card_id: 2885, lastmod: null }])

// Card page: the schema.org Product block.
const page = `<html><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Product","name":"생활 카드 | 카드고릴라",
"description":"생활 편의 영역 5% 할인, 디지털콘텐츠 50% 할인 | 생활카드","brand":{"@type":"Brand","name":"A카드"},"category":"신용",
"offers":{"lowPrice":20000,"availability":"https://schema.org/InStock"}}]}</script></html>`
assert.deepEqual(parseCardPage(page, 2885, null), {
  card_id: 2885, name: '생활 카드', issuer: 'A카드', kind: 'credit', summary: '생활 편의 영역 5% 할인, 디지털콘텐츠 50% 할인',
  annual_fee: '20000', available: true, lastmod: null,
})
assert.equal(parseCardPage(page.replace('InStock', 'Discontinued'), 1, null).available, false)
assert.equal(parseCardPage('<html></html>', 1, null), null)

// Extracted benefits keep only known categories and sane rates.
assert.deepEqual(cleanBenefits([
  { category: '생활', rate_pct: 5, label: '생활 5%' }, { category: '전체', rate_pct: 0.7, label: '' },
  { category: '여행', rate_pct: 3, label: 'x' }, { category: '생활', rate_pct: 0, label: 'x' },
], ['생활', '식비']), [{ category: '생활', rate_bps: 500, label: '생활 5%' }, { category: null, rate_bps: 70, label: '전체 0.7%' }])

// Report: owned card received, catalog upper bound, and a checked candidate evaluated exactly.
const ws = {
  cards: [{ id: 'own', name: '내 카드' }],
  categories: [{ id: 'life', name: '생활' }, { id: 'food', name: '식비' }],
  terms: [{ card_id: 'own', version: 1, effective_from: '2026-01-01', effective_until: null, source: 's', annual_fee: null, fee_month: null, excluded: [],
    tiers: [{ min_prior: '0', cap: '3000' }], rules: [{ label: '기본', category_ids: [], rate_bps: 100, min_purchase: '0', cap: null }] }],
  lines: [
    { tx: 'a', card_id: 'own', date: '2026-11-03', merchant: 'm', category_id: 'life', amount: '400000' },
    { tx: 'b', card_id: 'own', date: '2026-10-03', merchant: 'm', category_id: 'life', amount: '500000' },
  ],
  spending: [{ month: '2026-11', category_id: 'life', amount: '400000' }, { month: '2026-11', category_id: 'food', amount: '100000' },
    { month: '2026-10', category_id: 'life', amount: '500000' }],
  statements: [], overrides: [], ledger_start: '2026-01-01',
}
const catalog = [
  { card_id: 10, name: '생활 카드', issuer: 'A', kind: 'credit', summary: '', annual_fee: '12000', available: true, lastmod: null, extracted: true,
    benefits: [{ category: '생활', rate_bps: 500, label: '생활 5%' }, { category: '식비', rate_bps: 5000, label: '식비 50%' }] },
  { card_id: 11, name: '단종 카드', issuer: 'B', kind: 'credit', summary: '', annual_fee: null, available: false, lastmod: null, extracted: true,
    benefits: [{ category: null, rate_bps: 900, label: '전체' }] },
  { card_id: 12, name: '약한 카드', issuer: 'C', kind: 'check', summary: '', annual_fee: '0', available: true, lastmod: null, extracted: true,
    benefits: [{ category: null, rate_bps: 10, label: '0.1%' }] },
]
const report = buildReport(ws, { catalog, candidates: [], refreshed_at: null }, '2026-11', '2026-12-01', 'now')
// Own card: 1% of 400,000 = 4,000, capped at 3,000 → 1,000 missed.
assert.deepEqual(report.cards, [{ name: '내 카드', spend: '400000', benefit: '3000', missed: '1000', note: '월 한도 3,000원 다 씀' }])
assert.equal(report.received, '3000')
assert.equal(report.spend, '500000')
assert.deepEqual(report.categories.map((c) => [c.name, c.share_bps]), [['생활', 8000], ['식비', 2000]])
// Card 10: 5% of life 400,000 = 20,000 (the 50% food offer is above the broad-rate limit), minus 1,000 a month fee.
assert.equal(report.picks.length, 1)
assert.deepEqual([report.picks[0].card_id, report.picks[0].benefit, report.picks[0].net, report.picks[0].diff, report.picks[0].confirmed], [10, '20000', '19000', '16000', false])
assert.equal(report.compared, 2)

// Checked terms: 5% on life with a 10,000 cap and 300,000 prior spend → exact 10,000.
const terms = { ...draftTerms(catalog[0], ws.categories, '2026-12-01'), tiers: [{ min_prior: '300000', cap: null }] }
terms.rules = terms.rules.map((r) => ({ ...r, cap: '10000' }))
assert.deepEqual(terms.rules.map((r) => [r.label, r.category_ids, r.rate_bps]), [['생활 5%', ['life'], 500], ['식비 50%', ['food'], 5000]])
const exact = buildReport(ws, { catalog, candidates: [{ card_id: 10, terms }], refreshed_at: null }, '2026-11', '2026-12-01', 'now')
const pick = exact.picks.find((p) => p.card_id === 10)
// life 10,000 (capped) + food 50% of 100,000 capped at 10,000 = 20,000; minus 1,000 fee.
assert.deepEqual([pick.benefit, pick.net, pick.confirmed], ['20000', '19000', true])
// Without enough prior spend the candidate gives nothing but is still listed because it was checked.
const strict = { ...terms, tiers: [{ min_prior: '900000', cap: null }] }
const none = buildReport(ws, { catalog, candidates: [{ card_id: 10, terms: strict }], refreshed_at: null }, '2026-11', '2026-12-01', 'now').picks.find((p) => p.card_id === 10)
assert.deepEqual([none.benefit, none.confirmed, none.lines.at(-1).note], ['0', true, '미달 · 혜택 없음'])
console.log('card catalog tests passed')
