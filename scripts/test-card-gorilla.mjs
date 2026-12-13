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
const g = await import('../src/lib/card-gorilla.ts')

// Won amounts as CardGorilla writes them.
assert.equal(g.parseWon('3천원'), 3000n)
assert.equal(g.parseWon('1만 5천원'), 15000n)
assert.equal(g.parseWon('15,000원'), 15000n)
assert.equal(g.parseWon('30만원'), 300000n)
assert.equal(g.parseWon('원'), null)

// Images only from CardGorilla's CDN.
assert.equal(g.imageUrl({ url: 'https://d1c5n4ri2guedi.cloudfront.net/card/13/card_img/28201/13card.png' }), 'https://d1c5n4ri2guedi.cloudfront.net/card/13/card_img/28201/13card.png')
assert.equal(g.imageUrl({ url: 'https://evil.example.com/card/13/x.png' }), null)
assert.equal(g.imageUrl({ url: 'http://d1c5n4ri2guedi.cloudfront.net/card/13/x.png' }), null)

// Links and numbers typed in place of a name.
assert.equal(g.cardIdFrom('https://www.card-gorilla.com/card/detail/13'), 13)
assert.equal(g.cardIdFrom('card-gorilla.com/card/detail/618?x=1'), 618)
assert.equal(g.cardIdFrom('2269'), 2269)
assert.equal(g.cardIdFrom('신한카드 Mr.Life'), null)

// Issuers from card_corps, plus a bank by its English name.
const issuers = [
  ...g.parseIssuers([{ idx: 2, name: '신한카드', name_eng: 'shinhan' }, { idx: 3, name: 'KB국민카드', name_eng: 'kookmin' }, { idx: 5, name: '우리카드', name_eng: 'woori' }, { bad: true }]),
  { id: 13, name: '케이뱅크', aliases: g.issuerAliases('케이뱅크', 'kbank') },
  { id: 47, name: '토스뱅크', aliases: g.issuerAliases('토스뱅크', 'tossbank') },
  { id: 53, name: '토스', aliases: g.issuerAliases('토스', '') },
]
assert.equal(g.findIssuer('HeyYoung 체크 (신한)', issuers)?.id, 2)
assert.equal(g.findIssuer('나라사랑 체크 (국민)', issuers)?.id, 3)
assert.equal(g.findIssuer('ONE(K-패스) 체크 (K뱅크)', issuers)?.id, 13)
assert.equal(g.findIssuer('화이트블랙 체크 (토스뱅크)', issuers)?.id, 47, 'the longest alias wins over 토스')
assert.equal(g.findIssuer('알 수 없는 카드', issuers), null)

// Ranking within an issuer: spacing and case do not matter, the card kind breaks ties, live cards come first.
const list = g.parseCardList({ data: [
  { idx: 618, name: '신한카드 Hey Young 체크', cate: 'CHK', corp_txt: '신한카드', card_img: { url: 'https://d1c5n4ri2guedi.cloudfront.net/card/618/card_img/1/a.png' } },
  { idx: 2891, name: '신한카드 Hey Young 체크(잔망루피)', cate: 'CHK', corp_txt: '신한카드', is_discon: true },
  { idx: 13, name: '신한카드 Mr.Life', cate: 'CRD', corp_txt: '신한카드' },
  { name: 'no id' },
] })
assert.equal(list.length, 3)
assert.deepEqual(g.rankCards('HeyYoung 체크 (신한)', list, 'check', issuers[0]).map((c) => c.id), [618, 2891])
assert.deepEqual(g.rankCards('신한카드 Mr.Life', list, 'credit', issuers[0]).map((c) => c.id), [13])
assert.deepEqual(g.rankCards('완전히 다른 이름', list, null, issuers[0]), [])

// A detail response: benefits without notices, fee from the fee text, prior-spend minimum.
const detail = g.parseCardDetail({
  idx: 13, name: '신한카드 Mr.Life', cate: 'CRD', corp: { idx: 2, name: '신한카드' }, pre_month_money: 300000,
  annual_fee_basic: '해외겸용 [15,000]원', annual_fee_detail: 'S&amp; 15,000원<br>해외겸용(VISA) 18,000원',
  card_img: { url: 'https://d1c5n4ri2guedi.cloudfront.net/card/13/card_img/28201/13card.png' },
  key_benefit: [
    { title: '편의점', comment: '편의점 10% 할인 (전월실적 30만원 이상)', info: '<p>1회 이용 금액 1만원까지</p><p>- 전월실적 30만원~50만원 : 1만원</p><p>- 전월실적 50만원 ~100만원 : 2만원</p><p>- 전월실적 100만원 이상 : 3만원&nbsp;</p>' },
    { title: '주유소', comment: '4대 정유사 리터당 60원 할인 (전월실적 30만원 이상)', info: '' },
    { title: '카페', comment: '카페 1천원 캐시백', info: '1만원 이상 결제 시 월 1회' },
    { title: '해외', comment: '해외 전 가맹점 1.2% 캐시백', info: '할부 거래 제외' },
    { title: '기본', comment: '국내외 가맹점 0.7% 적립', info: '' },
    { title: '유의사항', comment: '연체 시 제외', info: '' },
  ],
})
assert.equal(detail.name, '신한카드 Mr.Life')
assert.equal(detail.issuer, '신한카드')
assert.equal(detail.annual_fee, '15000')
assert.equal(detail.prior_month, '300000')
assert.equal(detail.benefits.length, 5, 'notices are left out')
assert.equal(g.parseCardDetail({ name: 'no id' }), null)
assert.equal(g.parseCardDetail(null), null)

// Draft rows: tier caps, per-unit benefits as notes, flat amounts with their minimum, overseas-only benefits.
const categories = [{ id: 'cafe', name: '카페·간식' }, { id: 'food', name: '외식' }, { id: 'store', name: '편의점' }]
const rows = detail.benefits.map((b, i) => g.draftRow(b, i, categories))
const [store, oil, cafe, abroad, base] = rows
assert.deepEqual([...store.tier_caps], [['300000', '10000'], ['500000', '20000'], ['1000000', '30000']])
assert.equal(store.rate_bps, 1000)
assert.deepEqual(store.suggestions, ['store'])
assert.match(oil.problem, /리터/)
assert.equal(cafe.flat, '1000')
assert.equal(cafe.min_purchase, '10000')
assert.deepEqual(cafe.suggestions, ['cafe'])
assert.ok(cafe.hint)
assert.equal(abroad.everywhere, false, 'an overseas benefit is not every merchant')
assert.equal(abroad.exclude_overseas, false)
assert.equal(base.everywhere, true)

const tiers = g.draftTiers(detail, rows)
assert.deepEqual(tiers.map((t) => t.min_prior), ['300000', '500000', '1000000'])
const rule = g.ruleFromRow(store, ['store'], tiers)
assert.deepEqual(rule.tier_caps, ['10000', '20000', '30000'])
assert.equal(rule.cap, null)
assert.equal(rule.label, '편의점 10% 할인')
assert.deepEqual(g.ruleFromRow(base, [], tiers).category_ids, [])
// One tier: the cap of that tier becomes the rule cap.
assert.equal(g.ruleFromRow(store, ['store'], [{ min_prior: '500000', cap: null }]).cap, '20000')
// No tier lines anywhere: the card's prior-spend minimum is the only tier.
assert.deepEqual(g.draftTiers({ prior_month: '200000' }, [cafe]).map((t) => t.min_prior), ['200000'])

assert.deepEqual(g.uniqueLabels([rule, rule].map((r) => ({ ...r }))).map((r) => r.label), ['편의점 10% 할인', '편의점 10% 할인 2'])

console.log('card-gorilla: ok')
