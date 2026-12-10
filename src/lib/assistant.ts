// AI finance assistant: the tools GPT may call and the number cards shown with each answer.
// Every amount is computed here from the ledger snapshot; GPT only words the answer and never sees memos or account numbers.
// Self-contained (no imports) so scripts/test-assistant.mjs can load it directly.

export type Txn = {
  id: string
  /** Seoul calendar day, YYYY-MM-DD. */
  day: string
  name: string
  /** KRW amount in won, always positive. */
  amount: bigint
  kind: string
  categories: { id: string; name: string }[]
  account: string | null
  reversed: boolean
}
export type BudgetSnap = {
  month: string
  total: bigint | null
  spent: bigint
  /** Recurring payments still due this month (KRW). */
  scheduled: bigint
  /** Budgets are set on category groups. */
  groups?: { id: string; name: string; budget: bigint | null; spent: bigint }[]
  /** Older clients still send minor categories; their budgets are always empty now. */
  categories?: { id: string; name: string; budget: bigint | null; spent: bigint }[]
}
export type IncomeSnap = {
  received: bigint
  previous: bigint
  average: bigint | null
  recurring: { name: string; due: string; amount: bigint; received: boolean }[]
}
export type GoalSnap = { name: string; target: bigint; saved: bigint; percent: number; required: bigint | null; targetDate: string | null; state: string }
export type CardChoice = { card: string; benefit: bigint; rate: string; note: string }
export type Snapshot = {
  today: string
  demo: boolean
  /** Confirmed KRW ledger rows for the last 13 months; null when they could not be read. */
  transactions: Txn[] | null
  categories: { id: string; name: string }[]
  budget: BudgetSnap | null
  income: IncomeSnap | null
  goals: GoalSnap[] | null
  cardCategories: { id: string; name: string }[]
  recommend: ((categoryId: string | null, amount: bigint, day: string) => CardChoice[]) | null
}

export type MetricItem = { label: string; amount: string; note?: string; tone?: 'positive' | 'negative' }
export type ListRow = { label: string; detail: string; amount: string; sign?: '+' | '−' }
export type Card =
  | { kind: 'metrics'; items: MetricItem[]; href?: string; link?: string }
  | { kind: 'list'; title: string; rows: ListRow[]; note?: string; href?: string; link?: string }
  | { kind: 'progress'; title: string; items: { label: string; percent: number; detail: string }[]; href?: string; link?: string }
export type ToolResult = { output: Record<string, unknown>; cards: Card[] }

export const toolLabels: Record<string, string> = {
  spending_summary: '소비 합계를 계산하는 중',
  search_transactions: '거래를 찾는 중',
  monthly_overview: '이번 달 흐름을 살펴보는 중',
  goals_status: '저축 목표를 확인하는 중',
  recommend_card: '카드 혜택을 비교하는 중',
}

const month = { type: 'string', description: 'YYYY-MM' }
const day = { type: 'string', description: 'YYYY-MM-DD' }
/** OpenAI function definitions. Descriptions are Korean because the assistant answers in Korean. */
export const toolSpecs = [
  {
    name: 'spending_summary',
    description: '기간(월 단위)의 확정 지출 합계, 분류별·가맹점별 상위 항목, 직전 같은 길이 기간과의 비교를 계산한다. 분류 또는 가맹점으로 좁힐 수 있다.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['from_month'],
      properties: {
        from_month: month, to_month: { ...month, description: 'YYYY-MM. 없으면 from_month 한 달' },
        category: { type: 'string', description: '지출 분류 이름(예: 외식)' }, merchant: { type: 'string', description: '가맹점 이름 일부' },
      },
    },
  },
  {
    name: 'search_transactions',
    description: '확정 거래를 조건으로 찾는다. 이름(가맹점·입금처) 또는 분류 이름 검색, 기간, 종류, 금액 범위. 최대 20건과 전체 건수·합계를 돌려준다.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        query: { type: 'string', description: '가맹점·입금처·분류 이름 일부' }, category: { type: 'string', description: '분류 이름' },
        from_date: day, to_date: day, type: { type: 'string', enum: ['expense', 'income', 'transfer', 'any'] },
        min_amount: { type: 'integer', minimum: 0 }, max_amount: { type: 'integer', minimum: 0 },
        sort: { type: 'string', enum: ['newest', 'largest'] }, limit: { type: 'integer', minimum: 1, maximum: 20 },
      },
    },
  },
  {
    name: 'monthly_overview',
    description: '한 달의 수입, 지출, 예산 잔액, 예산 초과·주의 분류, 지난달 대비 많이 늘어난 분류, 남은 정기 수입, 저축 목표를 요약한다. 코칭과 절약 제안의 근거로 쓴다.',
    parameters: { type: 'object', additionalProperties: false, properties: { month: { ...month, description: 'YYYY-MM. 없으면 이번 달' } } },
  },
  {
    name: 'goals_status',
    description: '저축 목표별 목표 금액, 모은 금액, 진행률, 목표일까지 매달 필요한 금액과 상태를 돌려준다.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'recommend_card',
    description: '보유 카드 중 업종과 금액으로 결제했을 때 예상 혜택이 큰 순서로 비교한다. 카드 발급·해지는 제안하지 않는다.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['amount'],
      properties: { category: { type: 'string', description: '업종(지출 분류) 이름' }, amount: { type: 'integer', minimum: 1 }, date: day },
    },
  },
] as const
export type ToolName = (typeof toolSpecs)[number]['name']
export const toolNames = new Set<string>(toolSpecs.map((t) => t.name))

const purchaseKinds = new Set(['purchase_credit', 'purchase_debit', 'purchase_cash', 'transfer_fee', 'loan_interest'])
const transferKinds = new Set(['own_transfer', 'card_payment', 'loan_repayment'])
const isMonth = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v)
const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(v)
const text = (v: unknown, max = 50) => typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : ''
const won = (v: bigint) => v.toLocaleString('ko-KR') + '원'
const norm = (v: string) => v.toLocaleLowerCase('ko').replace(/[\s·・.,/()-]/g, '')

export function addMonths(m: string, offset: number) {
  const index = Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1 + offset
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`
}
const monthsBetween = (from: string, to: string) => (Number(to.slice(0, 4)) * 12 + Number(to.slice(5, 7))) - (Number(from.slice(0, 4)) * 12 + Number(from.slice(5, 7))) + 1
const monthLabel = (m: string, today: string) => (m.slice(0, 4) === today.slice(0, 4) ? '' : m.slice(0, 4) + '년 ') + Number(m.slice(5, 7)) + '월'
const periodLabel = (from: string, to: string, today: string) => from === to ? monthLabel(from, today) : monthLabel(from, today) + '~' + monthLabel(to, today)
const dayLabel = (d: string) => Number(d.slice(5, 7)) + '/' + Number(d.slice(8))
const percentChange = (now: bigint, before: bigint) => before > 0n ? Number(((now - before) * 1000n) / before) / 10 : null

/** Signed contribution of a row to spending: purchases, fees and interest count; refunds reduce; reversed rows cancel out. */
export function spendingAmount(t: Txn) {
  if (t.reversed) return 0n
  if (purchaseKinds.has(t.kind)) return t.amount
  if (t.kind === 'purchase_refund') return -t.amount
  return 0n
}
export function txnType(kind: string) {
  if (purchaseKinds.has(kind)) return 'expense'
  if (kind === 'income') return 'income'
  if (transferKinds.has(kind)) return 'transfer'
  return 'other'
}

/** Best category match for a name GPT passed: exact, then containment either way. Ambiguous or missing returns the candidates. */
export function matchCategory(name: string, options: { id: string; name: string }[]) {
  const needle = norm(name)
  if (!needle) return { match: null, candidates: [] as string[] }
  const exact = options.filter((o) => norm(o.name) === needle)
  if (exact.length) return { match: exact[0], candidates: [] }
  const near = options.filter((o) => norm(o.name).includes(needle) || needle.includes(norm(o.name)))
  if (near.length === 1) return { match: near[0], candidates: [] }
  return { match: null, candidates: (near.length ? near : options).map((o) => o.name).slice(0, 30) }
}

function links(snap: Snapshot) {
  const q = (params: Record<string, string>) => {
    const search = new URLSearchParams(snap.demo ? { mode: 'demo', ...params } : params).toString()
    return search ? '?' + search : ''
  }
  return {
    transactions: (params: Record<string, string> = {}) => '/transactions' + q(params),
    budgets: snap.demo ? '/demo/budgets' : '/budgets',
    goals: '/goals' + q({}), income: '/income' + q({}), cards: '/card-benefits' + q({}),
  }
}

const unavailable = (what: string): ToolResult => ({ output: { error: what + ' 데이터를 불러오지 못했습니다. 숫자를 추측하지 말고 해당 화면을 확인하라고 안내하세요.' }, cards: [] })

function spendingSummary(args: Record<string, unknown>, snap: Snapshot): ToolResult {
  if (!snap.transactions) return unavailable('거래')
  const current = snap.today.slice(0, 7)
  const from = isMonth(args.from_month) ? args.from_month : current
  let to = isMonth(args.to_month) ? args.to_month : from
  if (to < from) to = from
  if (to > current) to = current
  const length = Math.max(1, monthsBetween(from, to))
  let category: { id: string; name: string } | null = null
  const categoryName = text(args.category)
  if (categoryName) {
    const found = matchCategory(categoryName, snap.categories)
    if (!found.match) return { output: { error: `'${categoryName}' 분류를 찾지 못했습니다.`, available_categories: found.candidates }, cards: [] }
    category = found.match
  }
  const merchant = norm(text(args.merchant))
  const within = (t: Txn, a: string, b: string) => t.day.slice(0, 7) >= a && t.day.slice(0, 7) <= b
  const keep = (t: Txn) => (!category || t.categories.some((c) => c.id === category!.id)) && (!merchant || norm(t.name).includes(merchant))
  const rows = snap.transactions.filter((t) => within(t, from, to) && keep(t) && spendingAmount(t) !== 0n)
  const total = rows.reduce((sum, t) => sum + spendingAmount(t), 0n)
  const prevFrom = addMonths(from, -length), prevTo = addMonths(from, -1)
  const before = snap.transactions.filter((t) => within(t, prevFrom, prevTo) && keep(t)).reduce((sum, t) => sum + spendingAmount(t), 0n)
  const group = (key: (t: Txn) => string) => {
    const map = new Map<string, bigint>()
    for (const t of rows) map.set(key(t), (map.get(key(t)) ?? 0n) + spendingAmount(t))
    return [...map].filter(([, v]) => v > 0n).sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : 0)).slice(0, 5)
  }
  const byCategory = category ? [] : group((t) => t.categories[0]?.name ?? '미분류')
  const byMerchant = group((t) => t.name)
  const monthly = Array.from({ length }, (_, i) => addMonths(from, i)).map((m) => ({
    month: m, amount: rows.filter((t) => t.day.startsWith(m)).reduce((sum, t) => sum + spendingAmount(t), 0n).toString(),
  }))
  const split = rows.filter((t) => t.categories.length > 1).length
  const partial = to === current
  const label = periodLabel(from, to, snap.today) + (category ? ' ' + category.name : merchant ? ' ' + text(args.merchant) : ' 지출')
  const change = percentChange(total, before)
  const link = links(snap)
  const href = from === to ? link.transactions({ month: from, type: 'expense', ...(category ? { category: category.id } : {}) }) : link.transactions({ type: 'expense' })
  const cards: Card[] = [{
    kind: 'metrics', href, link: '거래 내역에서 보기',
    items: [
      { label, amount: total.toString(), note: rows.length + '건' + (partial ? ' · ' + dayLabel(snap.today) + '까지' : '') },
      { label: '직전 ' + (length === 1 ? '달' : length + '개월'), amount: before.toString(),
        note: change === null ? '비교할 지출 없음' : (change > 0 ? '+' : '') + change + '%', tone: change !== null && change > 0 ? 'negative' : 'positive' },
    ],
  }]
  const top = byCategory.length ? byCategory : byMerchant
  if (top.length > 1) cards.push({
    kind: 'list', title: byCategory.length ? '분류별 상위' : '가맹점별 상위',
    rows: top.map(([name, amount]) => ({ label: name, detail: total > 0n ? Math.round(Number((amount * 1000n) / total) / 10) + '%' : '', amount: amount.toString() })),
  })
  return {
    output: {
      period: { from, to, to_date_partial: partial ? snap.today : null }, category: category?.name ?? null, merchant: text(args.merchant) || null,
      total_won: total.toString(), count: rows.length, previous_period: { from: prevFrom, to: prevTo, total_won: before.toString(), change_percent: change },
      by_category: byCategory.map(([name, v]) => ({ name, won: v.toString() })), by_merchant: byMerchant.map(([name, v]) => ({ name, won: v.toString() })),
      monthly, note: split ? `여러 분류로 나눈 거래 ${split}건은 전체 금액으로 포함했습니다.` : undefined,
    },
    cards,
  }
}

function searchTransactions(args: Record<string, unknown>, snap: Snapshot): ToolResult {
  if (!snap.transactions) return unavailable('거래')
  const query = norm(text(args.query))
  const categoryName = text(args.category)
  let category: { id: string; name: string } | null = null
  if (categoryName) {
    const found = matchCategory(categoryName, snap.categories)
    if (!found.match) return { output: { error: `'${categoryName}' 분류를 찾지 못했습니다.`, available_categories: found.candidates }, cards: [] }
    category = found.match
  }
  const from = isDay(args.from_date) ? args.from_date : addMonths(snap.today.slice(0, 7), -12) + '-01'
  const to = isDay(args.to_date) ? args.to_date : snap.today
  const type = args.type === 'expense' || args.type === 'income' || args.type === 'transfer' ? args.type : null
  const min = typeof args.min_amount === 'number' && args.min_amount >= 0 ? BigInt(Math.floor(args.min_amount)) : null
  const max = typeof args.max_amount === 'number' && args.max_amount >= 0 ? BigInt(Math.floor(args.max_amount)) : null
  const limit = typeof args.limit === 'number' ? Math.min(20, Math.max(1, Math.floor(args.limit))) : 10
  const matches = snap.transactions.filter((t) => t.day >= from && t.day <= to && !t.reversed
    && (!type || txnType(t.kind) === type)
    && (!category || t.categories.some((c) => c.id === category!.id))
    && (!query || norm(t.name).includes(query) || t.categories.some((c) => norm(c.name).includes(query)))
    && (min === null || t.amount >= min) && (max === null || t.amount <= max))
  matches.sort(args.sort === 'largest' ? (a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : b.day.localeCompare(a.day)) : (a, b) => b.day.localeCompare(a.day) || b.id.localeCompare(a.id))
  const sum = matches.reduce((s, t) => s + (txnType(t.kind) === 'income' ? t.amount : spendingAmount(t) || t.amount), 0n)
  const shown = matches.slice(0, limit)
  const sign = (t: Txn): ListRow['sign'] => txnType(t.kind) === 'income' || t.kind === 'purchase_refund' ? '+' : txnType(t.kind) === 'expense' ? '−' : undefined
  const sameMonth = from.slice(0, 7) === to.slice(0, 7)
  const link = links(snap)
  const href = link.transactions({ ...(sameMonth ? { month: from.slice(0, 7) } : {}), ...(category ? { category: category.id } : {}), ...(type === 'expense' || type === 'income' ? { type } : {}) })
  return {
    output: {
      filters: { query: text(args.query) || null, category: category?.name ?? null, from, to, type: type ?? 'any', min_amount: min?.toString() ?? null, max_amount: max?.toString() ?? null },
      count: matches.length, total_won: sum.toString(),
      rows: shown.map((t) => ({ date: t.day, name: t.name, category: t.categories.map((c) => c.name).join(', ') || null, type: txnType(t.kind), won: t.amount.toString() })),
    },
    cards: matches.length ? [{
      kind: 'list', title: `찾은 거래 ${matches.length}건`, href, link: '거래 내역에서 보기',
      note: matches.length > shown.length ? `상위 ${shown.length}건만 표시했습니다. 합계 ${won(sum)}` : `합계 ${won(sum)}`,
      rows: shown.map((t) => ({ label: t.name, detail: dayLabel(t.day) + (t.categories[0] ? ' · ' + t.categories[0].name : ''), amount: t.amount.toString(), sign: sign(t) })),
    }] : [],
  }
}

function goalCards(goals: GoalSnap[], snap: Snapshot): Card[] {
  const active = goals.filter((g) => g.state !== 'closed')
  return active.length ? [{
    kind: 'progress', title: '저축 목표', href: links(snap).goals, link: '목표·저축에서 보기',
    items: active.map((g) => ({ label: g.name, percent: g.percent,
      detail: won(g.saved) + ' / ' + won(g.target) + (g.required !== null && g.required > 0n ? ' · 매달 ' + won(g.required) + ' 필요' : g.state === 'achieved' ? ' · 달성' : '') })),
  }] : []
}
const goalOutput = (g: GoalSnap) => ({ name: g.name, target_won: g.target.toString(), saved_won: g.saved.toString(), percent: g.percent,
  monthly_required_won: g.required?.toString() ?? null, target_date: g.targetDate, state: g.state })

function goalsStatus(snap: Snapshot): ToolResult {
  if (!snap.goals) return unavailable('저축 목표')
  return { output: { goals: snap.goals.map(goalOutput) }, cards: goalCards(snap.goals, snap) }
}

function monthlyOverview(args: Record<string, unknown>, snap: Snapshot): ToolResult {
  const current = snap.today.slice(0, 7)
  const m = isMonth(args.month) && args.month <= current ? args.month : current
  const prev = addMonths(m, -1)
  const active = m === current
  const cutoff = Number(snap.today.slice(8))
  const txns = snap.transactions
  const spend = (mm: string, untilDay?: number) => (txns ?? []).filter((t) => t.day.startsWith(mm) && (!untilDay || Number(t.day.slice(8)) <= untilDay)).reduce((s, t) => s + spendingAmount(t), 0n)
  const spent = txns ? spend(m) : null
  const previousSamePeriod = txns ? spend(prev, active ? cutoff : undefined) : null
  const income = txns ? txns.filter((t) => t.day.startsWith(m) && t.kind === 'income' && !t.reversed).reduce((s, t) => s + t.amount, 0n) : null
  const byCat = (mm: string, untilDay?: number) => {
    const map = new Map<string, bigint>()
    for (const t of txns ?? []) if (t.day.startsWith(mm) && (!untilDay || Number(t.day.slice(8)) <= untilDay))
      map.set(t.categories[0]?.name ?? '미분류', (map.get(t.categories[0]?.name ?? '미분류') ?? 0n) + spendingAmount(t))
    return map
  }
  const now = byCat(m), before = byCat(prev, active ? cutoff : undefined)
  const rising = [...now].map(([name, v]) => ({ name, won: v, previous: before.get(name) ?? 0n })).filter((c) => c.won > c.previous && c.won > 0n)
    .sort((a, b) => (b.won - b.previous > a.won - a.previous ? 1 : -1)).slice(0, 3)
  const budget = snap.budget && snap.budget.month === m ? snap.budget : null
  const remaining = budget && budget.total !== null ? budget.total - budget.spent - budget.scheduled : null
  const flagged = budget ? (budget.groups ?? budget.categories ?? []).filter((c) => c.budget !== null && c.budget > 0n && c.spent * 100n >= c.budget * 80n)
    .map((c) => ({ name: c.name, budget_won: c.budget!.toString(), spent_won: c.spent.toString(), over: c.spent > c.budget! })) : []
  const leftIncome = active && snap.income ? snap.income.recurring.filter((r) => !r.received) : []
  const link = links(snap)
  const items: MetricItem[] = []
  if (income !== null) items.push({ label: monthLabel(m, snap.today) + ' 수입', amount: income.toString(),
    note: leftIncome.length ? '남은 정기 수입 ' + won(leftIncome.reduce((s, r) => s + r.amount, 0n)) : undefined, tone: 'positive' })
  if (spent !== null) {
    const change = previousSamePeriod === null ? null : percentChange(spent, previousSamePeriod)
    items.push({ label: monthLabel(m, snap.today) + ' 지출', amount: spent.toString(),
      note: change === null ? undefined : '지난달 ' + (active ? '같은 기간' : '') + ' 대비 ' + (change > 0 ? '+' : '') + change + '%', tone: 'negative' })
  }
  if (remaining !== null) items.push({ label: '실제 남은 예산', amount: remaining.toString(),
    note: budget!.scheduled > 0n ? '남은 정기 결제 ' + won(budget!.scheduled) + ' 반영' : undefined, tone: remaining < 0n ? 'negative' : 'positive' })
  const cards: Card[] = items.length ? [{ kind: 'metrics', items, href: link.budgets, link: '예산에서 보기' }] : []
  if (flagged.length) cards.push({ kind: 'list', title: '예산 주의 대분류', href: link.budgets, link: '예산에서 보기',
    rows: flagged.map((c) => ({ label: c.name, detail: (c.over ? '초과 · ' : '80% 이상 · ') + '예산 ' + won(BigInt(c.budget_won)), amount: c.spent_won })) })
  else if (rising.length) cards.push({ kind: 'list', title: '지난달보다 늘어난 분류', href: link.transactions({ month: m, type: 'expense' }), link: '거래 내역에서 보기',
    rows: rising.map((c) => ({ label: c.name, detail: '+' + won(c.won - c.previous), amount: c.won.toString() })) })
  if (snap.goals) cards.push(...goalCards(snap.goals, snap))
  return {
    output: {
      month: m, as_of: active ? snap.today : null,
      income_won: income?.toString() ?? null, spending_won: spent?.toString() ?? null,
      previous_month_same_period_spending_won: previousSamePeriod?.toString() ?? null,
      budget: budget ? { total_won: budget.total?.toString() ?? null, spent_won: budget.spent.toString(), scheduled_recurring_won: budget.scheduled.toString(), remaining_won: remaining?.toString() ?? null } : null,
      budget_flags: flagged,
      rising_categories: rising.map((c) => ({ name: c.name, won: c.won.toString(), previous_won: c.previous.toString() })),
      income_plan: snap.income ? { average_recent_3_months_won: snap.income.average?.toString() ?? null, recurring_not_received: leftIncome.map((r) => ({ name: r.name, due: r.due, won: r.amount.toString() })) } : null,
      goals: snap.goals?.map(goalOutput) ?? null,
      unavailable: [txns ? null : '거래', budget ? null : '예산', snap.income ? null : '수입', snap.goals ? null : '목표'].filter(Boolean),
    },
    cards,
  }
}

function recommendCard(args: Record<string, unknown>, snap: Snapshot): ToolResult {
  if (!snap.recommend) return unavailable('카드 혜택')
  const amount = typeof args.amount === 'number' && args.amount >= 1 ? BigInt(Math.floor(args.amount)) : null
  if (amount === null) return { output: { error: '결제 금액이 필요합니다.' }, cards: [] }
  let category: { id: string; name: string } | null = null
  const categoryName = text(args.category)
  if (categoryName) {
    const found = matchCategory(categoryName, snap.cardCategories)
    if (!found.match) return { output: { error: `'${categoryName}' 업종을 찾지 못했습니다.`, available_categories: found.candidates }, cards: [] }
    category = found.match
  }
  const date = isDay(args.date) && args.date >= snap.today ? args.date : snap.today
  const ranked = snap.recommend(category?.id ?? null, amount, date)
  return {
    output: { category: category?.name ?? '업종 미지정', amount_won: amount.toString(), date,
      cards: ranked.map((r, i) => ({ rank: i + 1, card: r.card, expected_benefit_won: r.benefit.toString(), rate: r.rate, note: r.note })) },
    cards: ranked.length ? [{
      kind: 'list', title: (category?.name ?? '업종 미지정') + ' ' + won(amount) + ' 결제 시', href: links(snap).cards, link: '카드 혜택에서 보기',
      note: '예상 혜택은 등록한 약관 기준이며 원장에 반영하지 않습니다.',
      rows: ranked.slice(0, 4).map((r, i) => ({ label: (i === 0 && r.benefit > 0n ? '추천 · ' : '') + r.card, detail: r.rate + (r.note ? ' · ' + r.note : ''), amount: r.benefit.toString(), sign: '+' as const })),
    }] : [],
  }
}

export function runTool(name: string, args: Record<string, unknown>, snap: Snapshot): ToolResult {
  switch (name) {
    case 'spending_summary': return spendingSummary(args, snap)
    case 'search_transactions': return searchTransactions(args, snap)
    case 'monthly_overview': return monthlyOverview(args, snap)
    case 'goals_status': return goalsStatus(snap)
    case 'recommend_card': return recommendCard(args, snap)
    default: return { output: { error: '알 수 없는 도구입니다.' }, cards: [] }
  }
}

export function parseArguments(raw: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw)
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  } catch { return {} }
}

/** Only same-site paths are kept as card links. */
export const safeHref = (href: unknown): href is string => typeof href === 'string' && href.startsWith('/') && !href.startsWith('//') && !href.includes('\\') && href.length <= 300

/** Checks a card list before it is shown or saved: shape, sizes and links. Returns null when invalid. */
export function cleanCards(value: unknown): Card[] | null {
  if (!Array.isArray(value) || value.length > 8) return null
  const amount = (v: unknown) => typeof v === 'string' && /^-?\d{1,19}$/.test(v)
  const str = (v: unknown, max: number) => typeof v === 'string' && v.length <= max
  const opt = (v: unknown, max: number) => v === undefined || str(v, max)
  const out: Card[] = []
  for (const c of value as Record<string, unknown>[]) {
    if (!c || typeof c !== 'object') return null
    const link = { ...(safeHref(c.href) ? { href: c.href } : {}), ...(str(c.link, 40) ? { link: c.link as string } : {}) }
    if (c.kind === 'metrics' && Array.isArray(c.items) && c.items.length <= 4
      && c.items.every((i: Record<string, unknown>) => str(i?.label, 60) && amount(i.amount) && opt(i.note, 80) && (i.tone === undefined || i.tone === 'positive' || i.tone === 'negative')))
      out.push({ kind: 'metrics', items: c.items as MetricItem[], ...link })
    else if (c.kind === 'list' && str(c.title, 80) && opt(c.note, 120) && Array.isArray(c.rows) && c.rows.length <= 20
      && c.rows.every((r: Record<string, unknown>) => str(r?.label, 80) && str(r.detail, 80) && amount(r.amount) && (r.sign === undefined || r.sign === '+' || r.sign === '−')))
      out.push({ kind: 'list', title: c.title as string, rows: c.rows as ListRow[], ...(c.note ? { note: c.note as string } : {}), ...link })
    else if (c.kind === 'progress' && str(c.title, 80) && Array.isArray(c.items) && c.items.length <= 10
      && c.items.every((i: Record<string, unknown>) => str(i?.label, 80) && str(i.detail, 120) && typeof i.percent === 'number' && i.percent >= 0 && i.percent <= 100))
      out.push({ kind: 'progress', title: c.title as string, items: c.items as { label: string; percent: number; detail: string }[], ...link })
    else return null
  }
  return JSON.stringify(out).length <= 30000 ? out : null
}

/** Rules GPT follows. Numbers must come from tool results; the ledger is never changed from the assistant. */
export function systemPrompt(today: string, demo: boolean, categories: string[]) {
  return [
    '너는 개인 금융 관리 앱의 AI 금융 비서다. 한국어로, 존댓말로, 짧고 분명하게 답한다.',
    `오늘은 ${today}(한국 시간)이다.` + (demo ? ' 지금은 샘플 데이터 모드다.' : ''),
    '금액·건수·비율 같은 숫자는 반드시 도구 결과에 있는 값만 쓴다. 도구 결과에 없는 숫자를 계산하거나 추측하지 않는다. 데이터를 불러오지 못하면 그렇게 말한다.',
    '코칭을 요청받으면 monthly_overview 결과에서 예산 초과·주의 분류, 늘어난 분류, 남은 정기 수입, 저축 목표 진행을 근거로 실천할 수 있는 제안을 1~2개 한다.',
    '거래 승인·수정, 이체, 주식 주문, 카드 발급·해지는 할 수 없고 하지 않는다. 투자 종목 추천이나 개인 맞춤 투자 조언은 하지 않는다.',
    '질문이 모호하면 가장 그럴듯한 기간(기본은 이번 달)으로 조회하고 그 기간을 답에 밝힌다. 금융과 관계없는 질문에는 앱의 금융 데이터에 대해 도와줄 수 있다고 짧게 답한다.',
    categories.length ? '사용자의 지출 분류: ' + categories.slice(0, 60).join(', ') : '',
    [
      '답변 형식(반드시 지킨다):',
      '- 답변 아래에 도구 결과로 만든 숫자 카드와 링크가 자동으로 붙는다. 카드에 있는 금액을 본문에 나열하지 않는다.',
      '- 본문은 줄바꿈 없는 한 문단, 2~3문장, 200자 이내다. 첫 문장은 질문에 대한 결론, 다음 문장은 실천 제안 하나다.',
      '- 금액은 결론에 꼭 필요할 때만 하나 쓴다.',
      '- 제목, 목록 기호, 번호, 마크다운, "숫자 카드" 같은 안내 문구를 쓰지 않는다. 끝에 되묻는 질문을 붙이지 않는다.',
    ].join('\n'),
  ].filter(Boolean).join('\n')
}
