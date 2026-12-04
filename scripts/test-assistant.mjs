import assert from 'node:assert/strict'
import { addMonths, cleanCards, matchCategory, parseArguments, runTool, safeHref, spendingAmount, systemPrompt, toolSpecs } from '../src/lib/assistant.ts'

const food = { id: 'food', name: '식비·외식' }, cafe = { id: 'cafe', name: '카페' }, mart = { id: 'mart', name: '마트' }
const t = (id, day, name, amount, kind = 'purchase_credit', categories = [food], extra = {}) =>
  ({ id, day, name, amount: BigInt(amount), kind, categories, account: '카드', reversed: false, ...extra })
const transactions = [
  t('a', '2026-11-03', '김밥천국', 9000), t('b', '2026-11-20', '파스타집', 41000), t('c', '2026-11-21', '스타벅스', 5500, 'purchase_debit', [cafe]),
  t('d', '2026-10-05', '김밥천국', 8000), t('e', '2026-10-25', '이마트', 72000, 'purchase_cash', [mart]),
  t('f', '2026-12-02', '파스타집', 38000), t('g', '2026-12-03', '스타벅스', 6000, 'purchase_debit', [cafe]),
  t('h', '2026-11-22', '파스타집 환불', 10000, 'purchase_refund'), t('i', '2026-11-25', '취소된 저녁', 50000, 'purchase_credit', [food], { reversed: true }),
  t('j', '2026-12-01', '테스트 회사', 3500000, 'income', [{ id: 'salary', name: '급여' }]),
  t('k', '2026-11-30', '카드 대금', 120000, 'card_payment', []),
]
const snap = {
  today: '2026-12-04', demo: true, transactions, categories: [food, cafe, mart],
  budget: { month: '2026-12', total: 500000n, spent: 44000n, scheduled: 17000n,
    categories: [{ id: 'food', name: '식비·외식', budget: 40000n, spent: 38000n }, { id: 'cafe', name: '카페', budget: 50000n, spent: 6000n }] },
  income: { received: 3500000n, previous: 0n, average: null, recurring: [{ name: '월급', due: '2026-12-10', amount: 3500000n, received: true }, { name: '부업', due: '2026-12-25', amount: 200000n, received: false }] },
  goals: [{ name: '비상금', target: 3000000n, saved: 1100000n, percent: 36.6, required: null, targetDate: null, state: 'on_track' }],
  cardCategories: [mart, food],
  recommend: (category, amount) => [
    { card: '기본 적립 카드', benefit: amount / 100n, rate: '1%', note: '전 가맹점 적립' },
    { card: '온라인 쇼핑 카드', benefit: category === 'mart' ? amount * 5n / 100n : 0n, rate: category === 'mart' ? '5%' : '0%', note: '' },
  ].sort((a, b) => Number(b.benefit - a.benefit)),
}
const json = (value) => JSON.parse(JSON.stringify(value))

assert.equal(addMonths('2026-01', -1), '2025-12')
assert.equal(addMonths('2026-12', 1), '2027-01')
assert.equal(spendingAmount(transactions[7]), -10000n)
assert.equal(spendingAmount(transactions[8]), 0n)
assert.deepEqual(matchCategory('외식', [food, cafe]).match, food)
assert.deepEqual(matchCategory('카 페', [food, cafe]).match, cafe)
assert.equal(matchCategory('여행', [food, cafe]).match, null)
assert.deepEqual(matchCategory('여행', [food, cafe]).candidates, ['식비·외식', '카페'])
assert.deepEqual(parseArguments('{"from_month":"2026-11"}'), { from_month: '2026-11' })
assert.deepEqual(parseArguments('not json'), {})
assert.deepEqual(parseArguments('[1]'), {})
assert.equal(toolSpecs.length, 5)

// November eating out: 9,000 + 41,000 − 10,000 refund; the reversed dinner does not count. October had 8,000.
let r = runTool('spending_summary', { from_month: '2026-11', category: '외식' }, snap)
assert.equal(r.output.total_won, '40000')
assert.equal(r.output.count, 3)
assert.equal(r.output.previous_period.total_won, '8000')
assert.equal(r.output.previous_period.change_percent, 400)
assert.equal(r.cards[0].kind, 'metrics')
assert.equal(r.cards[0].items[0].amount, '40000')
assert.equal(r.cards[0].href, '/transactions?mode=demo&month=2026-11&type=expense&category=food')
assert.doesNotThrow(() => JSON.stringify(r.output))

// All November spending, grouped by category; card payments and income are not spending.
r = runTool('spending_summary', { from_month: '2026-11' }, snap)
assert.equal(r.output.total_won, '45500')
assert.deepEqual(json(r.output.by_category), [{ name: '식비·외식', won: '40000' }, { name: '카페', won: '5500' }])
assert.equal(r.cards[1].kind, 'list')
// A future end month is clamped to this month; the current month is marked partial.
r = runTool('spending_summary', { from_month: '2026-12', to_month: '2027-03' }, snap)
assert.equal(r.output.period.to, '2026-12')
assert.equal(r.output.period.to_date_partial, '2026-12-04')
r = runTool('spending_summary', { from_month: '2026-11', category: '여행' }, snap)
assert.match(r.output.error, /여행/)
assert.deepEqual(r.output.available_categories, ['식비·외식', '카페', '마트'])
assert.equal(r.cards.length, 0)

// Search: by name, amount floor and newest first; reversed rows are left out.
r = runTool('search_transactions', { query: '파스타', from_date: '2026-11-01', to_date: '2026-12-31' }, snap)
assert.equal(r.output.count, 3)
assert.deepEqual(r.output.rows.map((x) => x.date), ['2026-12-02', '2026-11-22', '2026-11-20'])
r = runTool('search_transactions', { min_amount: 40000, type: 'expense', sort: 'largest' }, snap)
assert.deepEqual(r.output.rows.map((x) => x.name), ['이마트', '파스타집'])
assert.equal(r.cards[0].rows[0].sign, '−')
r = runTool('search_transactions', { type: 'income' }, snap)
assert.equal(r.output.total_won, '3500000')
assert.equal(r.cards[0].rows[0].sign, '+')
r = runTool('search_transactions', { query: '없는가게' }, snap)
assert.equal(r.output.count, 0)
assert.equal(r.cards.length, 0)

// Overview: December so far vs November 1~4; remaining budget subtracts recurring payments still due.
r = runTool('monthly_overview', {}, snap)
assert.equal(r.output.month, '2026-12')
assert.equal(r.output.income_won, '3500000')
assert.equal(r.output.spending_won, '44000')
assert.equal(r.output.previous_month_same_period_spending_won, '9000')
assert.equal(r.output.budget.remaining_won, '439000')
assert.deepEqual(json(r.output.budget_flags), [{ name: '식비·외식', budget_won: '40000', spent_won: '38000', over: false }])
assert.deepEqual(json(r.output.income_plan.recurring_not_received), [{ name: '부업', due: '2026-12-25', won: '200000' }])
assert.deepEqual(r.cards.map((c) => c.kind), ['metrics', 'list', 'progress'])
assert.equal(r.cards[0].items.length, 3)
assert.equal(r.cards[0].href, '/demo/budgets')
assert.deepEqual(r.output.unavailable, [])
r = runTool('monthly_overview', {}, { ...snap, transactions: null, budget: null })
assert.deepEqual(r.output.unavailable, ['거래', '예산'])
assert.equal(r.output.spending_won, null)

r = runTool('goals_status', {}, snap)
assert.equal(r.output.goals[0].saved_won, '1100000')
assert.equal(r.cards[0].items[0].percent, 36.6)
assert.match(runTool('goals_status', {}, { ...snap, goals: null }).output.error, /불러오지/)

// Card recommendation: 80,000 at a mart favors the 5% card.
r = runTool('recommend_card', { category: '마트', amount: 80000 }, snap)
assert.equal(r.output.cards[0].card, '온라인 쇼핑 카드')
assert.equal(r.output.cards[0].expected_benefit_won, '4000')
assert.equal(r.cards[0].rows[0].label, '추천 · 온라인 쇼핑 카드')
assert.match(runTool('recommend_card', { category: '마트' }, snap).output.error, /금액/)
assert.match(runTool('recommend_card', { amount: 1000 }, { ...snap, recommend: null }).output.error, /카드 혜택/)
assert.match(runTool('unknown', {}, snap).output.error, /알 수 없는/)

// Connected mode links carry no sample flag.
r = runTool('spending_summary', { from_month: '2026-11' }, { ...snap, demo: false })
assert.equal(r.cards[0].href, '/transactions?month=2026-11&type=expense')

// Cards are checked before they are shown or saved.
assert.equal(safeHref('/transactions?month=2026-11'), true)
assert.equal(safeHref('//evil.example'), false)
assert.equal(safeHref('https://evil.example'), false)
const good = runTool('monthly_overview', {}, snap).cards
assert.deepEqual(cleanCards(json(good)), json(good))
assert.equal(cleanCards({}), null)
assert.equal(cleanCards(Array(9).fill(good[0])), null)
assert.equal(cleanCards([{ kind: 'metrics', items: [{ label: 'x', amount: '12.5' }] }]), null)
assert.equal(cleanCards([{ kind: 'script' }]), null)
assert.deepEqual(cleanCards([{ kind: 'list', title: 't', rows: [], href: 'javascript:alert(1)', link: '보기' }]), [{ kind: 'list', title: 't', rows: [], link: '보기' }])

const prompt = systemPrompt('2026-12-04', true, ['식비·외식', '카페'])
assert.match(prompt, /2026-12-04/)
assert.match(prompt, /도구 결과에 있는 값만/)
assert.match(prompt, /식비·외식, 카페/)

console.log('assistant tools: ok')
