// Card benefit terms, monthly benefit estimates and owned-card recommendations.
// Every amount is an integer KRW string; estimates are never written to the ledger.
export function monthOffset(month: string, offset: number) {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1 + offset, 1)).toISOString().slice(0, 7)
}

export type BenefitRule = {
  label: string
  category_ids: string[]
  rate_bps: number
  min_purchase: string
  cap: string | null
  // A flat discount per purchase in won; when set, rate_bps is 0.
  flat?: string | null
  // A rule cap per prior-spend tier (one entry per tier); replaces `cap` when present.
  tier_caps?: (string | null)[] | null
  exclude_installment?: boolean
  exclude_overseas?: boolean
  // Merchants the rule names, besides its categories; either one matching is enough. Spellings of one merchant are
  // separated by "/", the first being the name shown: "메가MGC커피/메가커피".
  merchants?: string[]
  // Merchants the rule leaves out even when it otherwise matches.
  except?: string[]
  // 잔돈 할인: the part of the purchase below this unit is the benefit (1000 → 21,900원 pays back 900원).
  unit?: string | null
  // The most one purchase can bring.
  max_benefit?: string | null
  // How many purchases a day, month and calendar year the rule pays for; rules of one `group` share the counts.
  per_day?: number | null
  per_month?: number | null
  per_year?: number | null
  group?: string | null
  // The rule's own prior-spend condition, in place of the card's tiers ('0' = none).
  min_prior?: string | null
  // Paid on top of the card's combined monthly cap.
  outside_cap?: boolean
  overseas_only?: boolean
  // Applied before every other rule that matches, even one worth more.
  first?: boolean
}
export type BenefitTier = { min_prior: string; cap: string | null }
export type BenefitTerms = {
  card_id: string
  version: number
  effective_from: string
  effective_until: string | null
  source: string
  annual_fee: string | null
  fee_month: number | null
  excluded: string[]
  tiers: BenefitTier[]
  rules: BenefitRule[]
  // Benefits the estimate leaves out, in words.
  notes?: string[]
  created_at?: string
}
// Purchases are positive, refunds negative with `original` pointing to the purchase.
export type BenefitLine = {
  tx: string
  card_id: string
  date: string
  merchant: string
  category_id: string | null
  amount: string
  original?: string | null
  installment?: boolean
  overseas?: boolean
}
export type BenefitStatement = { id: string; card_id: string; month: string; start: string | null; end: string | null; benefit: string | null }
export type PerformanceOverride = { card_id: string; month: string; amount: string; source: string }
export type CategorySpending = { month: string; category_id: string; amount: string }
export type BenefitWorkspace = {
  cards: { id: string; name: string; kind?: 'check' | 'credit' }[]
  categories: { id: string; name: string }[]
  terms: BenefitTerms[]
  lines: BenefitLine[]
  spending: CategorySpending[]
  statements: BenefitStatement[]
  overrides: PerformanceOverride[]
  ledger_start: string | null
}
export type Reason =
  | 'eligible'
  | 'no_terms'
  | 'unknown_performance'
  | 'prior_spend'
  | 'excluded'
  | 'category'
  | 'installment'
  | 'overseas'
  | 'min_purchase'
  | 'count'
  | 'cap'
  | 'refund'
export const reasonText: Record<Reason, string> = {
  eligible: '혜택 적용',
  no_terms: '적용 약관 없음',
  unknown_performance: '전월 실적 확인 필요',
  prior_spend: '전월 실적 미달',
  excluded: '실적·혜택 제외 업종',
  category: '혜택 대상 업종 아님',
  installment: '할부 결제 혜택 제외',
  overseas: '해외 결제 혜택 제외',
  min_purchase: '건당 최소 결제액 미달',
  count: '이용 횟수를 다 씀',
  cap: '월 한도 소진',
  refund: '환불 혜택 차감',
}
export type Performance = { amount: bigint | null; basis: 'override' | 'ledger' | 'partial' | 'unknown'; source?: string }
// `raw` is the benefit before monthly caps; `how` says how the rule pays ("5%", "건당 1,000원").
export type EvaluatedLine = { line: BenefitLine; reason: Reason; benefit: bigint; raw: bigint; how: string; rule: string; capped: boolean; count: string }
export type MonthResult = {
  month: string
  terms: BenefitTerms | null
  prior: Performance
  tier: number
  cap: bigint | null
  used: bigint
  total: bigint
  usage: Usage
  lines: EvaluatedLine[]
  current: Performance
  achieved: number
  gap: bigint | null
}

const amountPattern = /^(0|[1-9]\d{0,14})$/
export const isAmount = (v: unknown): v is string => typeof v === 'string' && amountPattern.test(v)
const min = (a: bigint, b: bigint | null) => (b === null || a < b ? a : b)
export const won = (v: bigint | string) => BigInt(v).toLocaleString('ko-KR') + '원'
export const rate = (bps: number) => (bps / 100).toLocaleString('ko-KR', { maximumFractionDigits: 2 }) + '%'
// How a rule pays: '건당 1,000원' for a flat rule, else its rate.
export const benefitText = (bps: number, flat?: string | null) => (flat ? '건당 ' + won(flat) : rate(bps))
export const lastDay = (month: string) =>
  month + '-' + String(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate()).padStart(2, '0')

export function termsAt(terms: BenefitTerms[], card: string, date: string) {
  const found = terms
    .filter((t) => t.card_id === card && t.effective_from <= date)
    .sort((a, b) => b.effective_from.localeCompare(a.effective_from) || b.version - a.version)[0]
  return found && (!found.effective_until || date <= found.effective_until) ? found : null
}

export function performance(ws: BenefitWorkspace, card: string, month: string, terms: BenefitTerms | null, through?: string): Performance {
  const override = !through && ws.overrides.find((o) => o.card_id === card && o.month === month)
  if (override) return { amount: BigInt(override.amount), basis: 'override', source: override.source }
  if (!ws.ledger_start || ws.ledger_start > lastDay(month)) return { amount: null, basis: 'unknown' }
  const excluded = new Set(terms?.excluded ?? [])
  const total = ws.lines
    .filter((l) => l.card_id === card && l.date.startsWith(month) && (!through || l.date <= through))
    .filter((l) => !l.category_id || !excluded.has(l.category_id))
    .reduce((v, l) => v + BigInt(l.amount), 0n)
  return { amount: total < 0n ? 0n : total, basis: ws.ledger_start > month + '-01' ? 'partial' : 'ledger' }
}

// Highest tier whose prior-spend threshold is met, or -1.
export function tierFor(terms: BenefitTerms, amount: bigint) {
  let found = -1
  terms.tiers.forEach((t, i) => {
    if (amount >= BigInt(t.min_prior)) found = i
  })
  return found
}

// Terms whose lowest tier needs no prior spend apply even when performance is unknown.
export const needsPerformance = (t: BenefitTerms) => BigInt(t.tiers[0].min_prior) > 0n
const tierWith = (t: BenefitTerms, p: Performance) => (p.amount !== null ? tierFor(t, p.amount) : needsPerformance(t) ? null : 0)

// Benefit of one rule on one purchase before monthly caps.
export const ruleBenefit = (r: BenefitRule, amount: bigint) =>
  min(r.unit ? amount % BigInt(r.unit) : r.flat ? min(BigInt(r.flat), amount) : (amount * BigInt(r.rate_bps)) / 10000n, r.max_benefit ? BigInt(r.max_benefit) : null)
// The rule's own monthly cap at a tier: tier_caps[tier] when given, else cap.
export const ruleCap = (r: BenefitRule, tier: number) => {
  const c = r.tier_caps ? (r.tier_caps[Math.max(tier, 0)] ?? null) : r.cap
  return c === null || c === undefined ? null : BigInt(c)
}
/** How a rule pays, without its conditions. */
export const ruleHow = (r: BenefitRule) =>
  r.unit ? won(r.unit) + ' 미만 잔돈 할인' : benefitText(r.rate_bps, r.flat) + (r.max_benefit ? ' (건당 최대 ' + won(r.max_benefit) + ')' : '')

export type PurchaseKind = { installment?: boolean; overseas?: boolean }
export type Purchase = PurchaseKind & { category_id: string | null; merchant?: string | null; amount: bigint; date: string }

// ---- Merchants ---------------------------------------------------------------------------------------------

const plain = (s: string) => s.toLowerCase().replace(/[^0-9a-z가-힣]/g, '')
/** Spellings of one merchant entry, the shown name first. */
export const spellings = (entry: string) => entry.split('/').map((s) => s.trim()).filter(Boolean)
// Spacing and case do not matter. A name in Latin letters ("CU", "KT") must stand alone, so it is not found inside another word.
function hasName(merchant: string, name: string) {
  const word = plain(name)
  if (!word) return false
  if (!/^[0-9a-z]+$/.test(word)) return plain(merchant).includes(word)
  const alone = new RegExp('(?<![0-9a-z])' + word + '(?![0-9a-z])')
  return alone.test(merchant.toLowerCase()) || alone.test(plain(merchant))
}
export const merchantIn = (merchant: string | null | undefined, entries: string[] | undefined) =>
  !!merchant && !!entries?.some((e) => spellings(e).some((name) => hasName(merchant, name)))
/** A rule for every merchant, rather than for named merchants or categories. */
export const everywhere = (r: BenefitRule) => !r.category_ids.length && !r.merchants?.length

const matches = (r: BenefitRule, p: Pick<Purchase, 'category_id' | 'merchant' | 'overseas'>) =>
  (everywhere(r) || (!!p.category_id && r.category_ids.includes(p.category_id)) || merchantIn(p.merchant, r.merchants))
  && !merchantIn(p.merchant, r.except) && (!r.overseas_only || !!p.overseas)

/** Where a rule applies, in words; with `most`, the names after that many are counted instead. */
export function ruleWhere(r: BenefitRule, category: (id: string) => string, most = Infinity) {
  const names = [...(r.merchants ?? []).map((m) => spellings(m)[0]), ...r.category_ids.map(category)].filter(Boolean)
  return names.length ? names.slice(0, most).join('·') + (names.length > most ? ' 외 ' + (names.length - most) + '곳' : '') : r.overseas_only ? '해외 모든 가맹점' : '모든 가맹점'
}
/** A rule's conditions and limits, in words, one per entry. */
export function ruleConditions(r: BenefitRule): string[] {
  const times = [r.per_day && '하루 ' + r.per_day + '번', r.per_month && '월 ' + r.per_month + '번', r.per_year && '연 ' + r.per_year + '번'].filter(Boolean)
  return [
    BigInt(r.min_purchase || 0) > 0n && won(r.min_purchase) + ' 이상 결제',
    times.length > 0 && times.join('·') + (r.group ? ' (' + r.group + ' 합쳐서)' : ''),
    r.tier_caps ? '월 ' + r.tier_caps.map((c, i) => i + 1 + '구간 ' + (c ? won(c) : '무제한')).join('·') : !!r.cap && '월 ' + won(r.cap) + '까지',
    r.min_prior === '0' ? '지난달 실적 없어도 적용' : !!r.min_prior && '지난달 ' + won(r.min_prior) + ' 이상',
    !!r.outside_cap && '통합 한도와 별도',
    !!r.overseas_only && !!(r.category_ids.length || r.merchants?.length) && '해외 결제만',
    !!r.first && '먼저 적용',
    !!r.exclude_installment && '할부 제외',
    !!r.exclude_overseas && '해외 제외',
    !!r.except?.length && r.except.map((m) => spellings(m)[0]).join('·') + ' 제외',
  ].filter((v): v is string => typeof v === 'string')
}

// ---- One purchase against a card's terms --------------------------------------------------------------------

/** What this month's purchases have used up so far, by rule label or shared group. */
export type Usage = { money: Map<string, bigint>; day: Map<string, number>; month: Map<string, number>; year: Map<string, number>; spent: bigint }
const noUsage = (): Usage => ({ money: new Map(), day: new Map(), month: new Map(), year: new Map(), spent: 0n })
const countKey = (r: BenefitRule) => (r.group ? '#' + r.group : r.label)
export type Times = { left: number; of: number; per: '하루' | '월' | '연' }
/** The count limit with the fewest uses left, or null when the rule has none. */
function timesLeft(r: BenefitRule, date: string, u: Usage): Times | null {
  const key = countKey(r)
  const all: Times[] = []
  if (r.per_month) all.push({ left: r.per_month - (u.month.get(key) ?? 0), of: r.per_month, per: '월' })
  if (r.per_year) all.push({ left: r.per_year - (u.year.get(key) ?? 0), of: r.per_year, per: '연' })
  if (r.per_day) all.push({ left: r.per_day - (u.day.get(key + date) ?? 0), of: r.per_day, per: '하루' })
  // Today's limit only matters once it is used up; until then the month or year says more.
  const spent = all.find((t) => t.left <= 0)
  return spent ? { ...spent, left: 0 } : (all.filter((t) => t.per !== '하루').sort((a, b) => a.left - b.left)[0] ?? all[0] ?? null)
}

type Choice = { reason: Reason; benefit: bigint; raw: bigint; rule: BenefitRule | null; left: bigint | null; times: Times | null }
// When no rule pays, the reason closest to paying is reported.
const nearest: Reason[] = ['min_purchase', 'count', 'prior_spend', 'unknown_performance', 'installment', 'overseas', 'category']

/** The rule that pays for a purchase: a `first` rule if one applies, else the one worth the most before monthly caps. */
function choose(t: BenefitTerms, prior: Performance, p: Purchase, u: Usage): Choice {
  const none = (reason: Reason, rule: BenefitRule | null = null, times: Times | null = null): Choice => ({ reason, benefit: 0n, raw: 0n, rule, left: null, times })
  if (p.category_id && t.excluded.includes(p.category_id)) return none('excluded')
  const cardTier = tierWith(t, prior)
  let missed = none('category')
  const miss = (reason: Reason, rule: BenefitRule, times: Times | null = null) => {
    if (nearest.indexOf(reason) < nearest.indexOf(missed.reason)) missed = none(reason, rule, times)
  }
  let best: { rule: BenefitRule; raw: bigint; times: Times | null } | null = null
  for (const r of t.rules) {
    if (!matches(r, p)) continue
    if (r.exclude_installment && p.installment) { miss('installment', r); continue }
    if (r.exclude_overseas && p.overseas) { miss('overseas', r); continue }
    if (r.min_prior !== null && r.min_prior !== undefined) {
      const need = BigInt(r.min_prior)
      if (need > 0n && prior.amount === null) { miss('unknown_performance', r); continue }
      if (need > 0n && prior.amount! < need) { miss('prior_spend', r); continue }
    } else if (cardTier === null) { miss('unknown_performance', r); continue }
    else if (cardTier < 0) { miss('prior_spend', r); continue }
    if (p.amount < BigInt(r.min_purchase)) { miss('min_purchase', r); continue }
    const times = timesLeft(r, p.date, u)
    if (times && times.left <= 0) { miss('count', r, times); continue }
    const raw = ruleBenefit(r, p.amount)
    const first = !!r.first && raw > 0n
    const bestFirst = !!best?.rule.first && best.raw > 0n
    if (!best || (first && !bestFirst) || (first === bestFirst && raw > best.raw)) best = { rule: r, raw, times }
  }
  if (!best) return missed
  const { rule, raw, times } = best
  const tier = Math.max(cardTier ?? 0, 0)
  const own = ruleCap(rule, tier)
  const caps = [
    rule.outside_cap || t.tiers[tier].cap === null ? null : BigInt(t.tiers[tier].cap!) - u.spent,
    own === null ? null : own - (u.money.get(rule.label) ?? 0n),
  ]
  const left = caps.reduce<bigint | null>((v, c) => (c === null ? v : v === null || c < v ? (c < 0n ? 0n : c) : v), null)
  const benefit = min(raw, left)
  return { reason: benefit === 0n && raw > 0n ? 'cap' : 'eligible', benefit, raw, rule, left, times }
}

const tally = (m: Map<string, number>, key: string) => m.set(key, (m.get(key) ?? 0) + 1)
function spend(u: Usage, r: BenefitRule, benefit: bigint, date: string) {
  if (benefit <= 0n) return
  u.money.set(r.label, (u.money.get(r.label) ?? 0n) + benefit)
  if (!r.outside_cap) u.spent += benefit
  tally(u.day, countKey(r) + date)
  tally(u.month, countKey(r))
  tally(u.year, countKey(r))
}

type Memo = Map<string, MonthResult>
function evaluate(ws: BenefitWorkspace, card: string, month: string, memo: Memo, today: string): MonthResult {
  const key = card + ':' + month
  const cached = memo.get(key)
  if (cached) return cached
  const prior = (t: BenefitTerms | null) => performance(ws, card, monthOffset(month, -1), t)
  const head = termsAt(ws.terms, card, month + '-01') ?? termsAt(ws.terms, card, lastDay(month))
  const headPrior = prior(head)
  const tierOf = (t: BenefitTerms | null, p: Performance) => (t ? (tierWith(t, p) ?? -1) : -1)
  const usage = noUsage()
  // Yearly counts need the calendar year's earlier months.
  if (ws.terms.some((t) => t.card_id === card && t.rules.some((r) => r.per_year))) {
    for (let m = month.slice(0, 4) + '-01'; m < month; m = monthOffset(m, 1)) {
      for (const e of evaluate(ws, card, m, memo, today).lines) if (e.count) tally(usage.year, e.count)
    }
  }
  let total = 0n
  const lines: EvaluatedLine[] = []
  const own = ws.lines
    .filter((l) => l.card_id === card && l.date.startsWith(month))
    .sort((a, b) => a.date.localeCompare(b.date) || Number(BigInt(b.amount) > 0n) - Number(BigInt(a.amount) > 0n) || a.tx.localeCompare(b.tx))
  for (const line of own) {
    const amount = BigInt(line.amount)
    const result = (reason: Reason, benefit = 0n) => lines.push({ line, reason, benefit, raw: benefit, how: '', rule: '', capped: false, count: '' })
    if (amount < 0n) {
      const origin = line.original
        ? (lines.find((e) => e.line.tx === line.original && BigInt(e.line.amount) > 0n) ?? earlier(ws, card, line.original, month, memo, today))
        : null
      const back = origin && origin.benefit > 0n ? -((origin.benefit * -amount) / BigInt(origin.line.amount)) : 0n
      total += back
      result('refund', back)
      continue
    }
    const t = termsAt(ws.terms, card, line.date)
    if (!t) { result('no_terms'); continue }
    const c = choose(t, t === head ? headPrior : prior(t), { ...line, amount }, usage)
    if (c.rule) spend(usage, c.rule, c.benefit, line.date)
    total += c.benefit
    lines.push({
      line, reason: c.reason, benefit: c.benefit, raw: c.raw, how: c.rule ? ruleHow(c.rule) : '', rule: c.rule?.label ?? '',
      capped: c.benefit < c.raw, count: c.rule && c.benefit > 0n ? countKey(c.rule) : '',
    })
  }
  const tier = tierOf(head, headPrior)
  const currentTerms = termsAt(ws.terms, card, month === today.slice(0, 7) ? today : lastDay(month)) ?? head
  const current = performance(ws, card, month, currentTerms, month === today.slice(0, 7) ? today : lastDay(month))
  const achieved = currentTerms && current.amount !== null ? tierFor(currentTerms, current.amount) : -1
  const next = currentTerms?.tiers[achieved + 1]
  const res: MonthResult = {
    month,
    terms: head,
    prior: headPrior,
    tier,
    cap: head && tier >= 0 && head.tiers[tier].cap !== null ? BigInt(head.tiers[tier].cap!) : null,
    used: usage.spent,
    total,
    usage,
    lines,
    current,
    achieved,
    gap: next && current.amount !== null ? BigInt(next.min_prior) - current.amount : null,
  }
  memo.set(key, res)
  return res
}

function earlier(ws: BenefitWorkspace, card: string, tx: string, month: string, memo: Memo, today: string) {
  const origin = ws.lines.find((l) => l.tx === tx && l.card_id === card && BigInt(l.amount) > 0n)
  if (!origin || origin.date.slice(0, 7) >= month) return null
  return evaluate(ws, card, origin.date.slice(0, 7), memo, today).lines.find((e) => e.line.tx === tx) ?? null
}

export function benefitBook(ws: BenefitWorkspace, today: string) {
  const memo: Memo = new Map()
  return { month: (card: string, m: string) => evaluate(ws, card, m, memo, today) }
}

export type Recommendation = {
  card: { id: string; name: string }
  reason: Reason
  benefit: bigint
  // How the rule pays, and the rule itself: the one that pays, or the closest one that does not (see `reason`).
  how: string
  rule: string
  pays: BenefitRule | null
  counts: boolean
  gap: bigint | null
  remaining: bigint | null
  times: Times | null
  terms: BenefitTerms | null
}

type Query = Omit<Purchase, 'merchant'> & { merchant?: string | null }
function rank(ws: BenefitWorkspace, book: ReturnType<typeof benefitBook>, input: Query): Recommendation[] {
  return ws.cards
    .map((card): Recommendation => {
      const res = book.month(card.id, input.date.slice(0, 7))
      const t = termsAt(ws.terms, card.id, input.date)
      const counts = !!t && !(input.category_id && t.excluded.includes(input.category_id))
      const gap = res.gap === null ? null : res.gap - (counts ? input.amount : 0n)
      if (!t) return { card, reason: 'no_terms', benefit: 0n, how: '', rule: '', pays: null, counts, gap, remaining: null, times: null, terms: null }
      const p = t === res.terms ? res.prior : performance(ws, card.id, monthOffset(input.date.slice(0, 7), -1), t)
      const c = choose(t, p, input, res.usage)
      return {
        card, reason: c.reason, benefit: c.benefit, how: c.rule ? ruleHow(c.rule) : '', rule: c.rule?.label ?? '', pays: c.rule,
        counts, gap, remaining: c.left, times: c.times, terms: t,
      }
    })
    .sort(
      (a, b) =>
        Number(b.benefit - a.benefit) ||
        Number(b.counts && (b.gap ?? -1n) >= 0n) - Number(a.counts && (a.gap ?? -1n) >= 0n) ||
        a.card.name.localeCompare(b.card.name, 'ko'),
    )
}

export const recommend = (ws: BenefitWorkspace, input: Query, today: string) => rank(ws, benefitBook(ws, today), input)

/** The category this merchant's purchases usually have, so typing a merchant is enough. */
export function usualCategory(ws: BenefitWorkspace, merchant: string) {
  const counts = new Map<string, number>()
  if (plain(merchant)) for (const l of ws.lines) if (l.category_id && hasName(l.merchant, merchant)) tally(counts, l.category_id)
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
}

// ---- Where to pay with which card ---------------------------------------------------------------------------

export type Place = {
  // Merchant names, and category names for rules that name a category.
  names: string[]
  // Purchases there in the recent period, on any owned card.
  visits: number
  pick: Recommendation
}
/** A place row in words: what it is, what it brings and how much of it is left this month. */
export function placeText(p: Place) {
  const { pick } = p
  const rule = pick.pays
  const byName = !rule || !!rule.unit || everywhere(rule)
  const title = byName ? p.names.slice(0, 3).join('·') : rule.label.replace(/\s*\(.*\)$/, '')
  const names = (byName ? p.names.slice(3) : p.names).filter((n) => n !== title)
  const shown = names.slice(0, 5).join('·') + (names.length > 5 ? ' 외 ' + (names.length - 5) + '곳' : '')
  const need = rule?.min_prior ?? pick.terms?.tiers[0].min_prior ?? '0'
  const left = pick.benefit === 0n
    ? pick.reason === 'prior_spend' ? '지난달 실적 ' + won(need) + '을 못 채웠어요'
      : pick.reason === 'unknown_performance' ? '지난달 실적을 입력해 주세요'
        : pick.reason === 'count' && pick.times ? (pick.times.per === '하루' ? '오늘 ' : pick.times.per === '월' ? '이번 달 ' : '올해 ') + pick.times.of + '번을 다 썼어요'
          : pick.reason === 'cap' ? '이번 달 한도를 다 썼어요' : reasonText[pick.reason]
    : [
        pick.times && pick.times.per !== '하루' && pick.times.per + ' ' + pick.times.of + '번 중 ' + pick.times.left + '번',
        pick.remaining !== null && '한도 ' + won(pick.remaining),
      ].filter(Boolean).join(' · ').replace(/$/, ' 남음').replace(/^ 남음$/, '한도 없음')
  return { title, names: shown, how: pick.how, condition: rule && BigInt(rule.min_purchase) > 0n ? won(rule.min_purchase) + ' 이상' : '', left }
}
export type PlaceGuide = {
  // Places with a benefit of their own, the most visited first.
  places: Place[]
  // Places whose benefit does not apply this month (prior spend, used-up counts or caps), with the reason.
  waiting: Place[]
  // The best card everywhere else.
  rest: Recommendation | null
}

/** For every merchant and category the owned cards name, the card worth using there now. Places that share a card and a rule are one row. */
export function placeGuide(ws: BenefitWorkspace, today: string, recentDays = 90): PlaceGuide {
  const book = benefitBook(ws, today)
  const since = new Date(Date.parse(today) - recentDays * 86400000).toISOString().slice(0, 10)
  const recent = ws.lines.filter((l) => l.date >= since && BigInt(l.amount) > 0n)
  const names = new Map(ws.categories.map((c) => [c.id, c.name]))
  type Spot = { name: string; merchant: string | null; category: string | null }
  const spots = new Map<string, Spot>()
  for (const card of ws.cards) {
    for (const r of termsAt(ws.terms, card.id, today)?.rules ?? []) {
      if (r.overseas_only) continue
      for (const entry of r.merchants ?? []) {
        const [name] = spellings(entry)
        if (name && !spots.has('m' + plain(name))) spots.set('m' + plain(name), { name, merchant: entry, category: null })
      }
      for (const id of r.category_ids) if (names.has(id) && !spots.has('c' + id)) spots.set('c' + id, { name: names.get(id)!, merchant: null, category: id })
    }
  }
  const rows = new Map<string, Place & { waits: boolean; seen: { name: string; visits: number }[] }>()
  for (const spot of spots.values()) {
    const seen = recent.filter((l) => (spot.merchant ? merchantIn(l.merchant, [spot.merchant]) : l.category_id === spot.category))
    const average = seen.length ? seen.reduce((v, l) => v + BigInt(l.amount), 0n) / BigInt(seen.length) : 0n
    const merchant = spot.merchant ? spellings(spot.merchant)[0] : null
    const category_id = spot.category ?? (merchant ? usualCategory(ws, merchant) : null)
    // Try the usual amount here, but at least one that some card pays for; with no visits, one that meets every card's
    // minimum. An odd 500원 stands for what 잔돈 rules bring on average.
    const rules = ws.cards.flatMap((c) => termsAt(ws.terms, c.id, today)?.rules ?? []).filter((r) => !everywhere(r) && matches(r, { category_id, merchant }))
    const minimums = rules.map((r) => BigInt(r.min_purchase)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    const floor = (seen.length ? minimums[0] : minimums.at(-1)) ?? 0n
    let amount = average > floor ? average : floor
    if (amount === 0n) amount = 10000n
    if (rules.some((r) => r.unit && amount >= BigInt(r.min_purchase))) amount = (amount / 1000n) * 1000n + 500n
    const ranked = rank(ws, book, { category_id, merchant, amount, date: today })
    const own = ranked.find((r) => r.benefit > 0n && r.pays && !everywhere(r.pays))
    const best = ranked[0]
    const found = own && best.benefit === own.benefit ? own : null
    const blocked = found ? null : (ranked.find((r) => r.benefit === 0n && r.pays && !everywhere(r.pays) && r.reason !== 'min_purchase') ?? null)
    const pick = found ?? blocked
    if (!pick) continue
    const key = pick.card.id + '|' + pick.rule + '|' + pick.reason
    const row = rows.get(key)
    if (row) { row.seen.push({ name: spot.name, visits: seen.length }); row.visits += seen.length }
    else rows.set(key, { names: [], seen: [{ name: spot.name, visits: seen.length }], visits: seen.length, pick, waits: !found })
  }
  const order = (a: Place, b: Place) => b.visits - a.visits || Number(b.pick.benefit - a.pick.benefit)
  const list = [...rows.values()].sort(order)
  const other = rank(ws, book, { category_id: null, merchant: null, amount: 10000n, date: today }).find((r) => r.benefit > 0n) ?? null
  const strip = ({ seen, visits, pick }: (typeof list)[number]): Place => ({ names: seen.sort((a, b) => b.visits - a.visits).map((n) => n.name), visits, pick })
  return { places: list.filter((r) => !r.waits).map(strip), waiting: list.filter((r) => r.waits).map(strip), rest: other }
}

// Average monthly spending per category over the completed months before `month`.
export function categoryGuide(ws: BenefitWorkspace, month: string, today: string) {
  const complete = [-3, -2, -1].map((n) => monthOffset(month, n)).filter((m) => ws.ledger_start && ws.ledger_start <= m + '-01')
  // Without a complete month, fall back to the selected month so far.
  const partial = !complete.length
  const months = partial ? [month] : complete
  const book = benefitBook(ws, today)
  return ws.categories
    .map((category) => {
      const total = ws.spending
        .filter((s) => s.category_id === category.id && months.includes(s.month))
        .reduce((v, s) => v + BigInt(s.amount), 0n)
      const average = total / BigInt(months.length)
      const options = ws.cards
        .map((card) => {
          const t = termsAt(ws.terms, card.id, month === today.slice(0, 7) ? today : month + '-01')
          if (!t) return null
          const res = book.month(card.id, month)
          // A flat rule pays per purchase; the monthly average stands in for one purchase here.
          const c = choose(t, res.prior, { category_id: category.id, amount: average, date: today }, noUsage())
          if (!c.rule || c.reason !== 'eligible' || c.raw === 0n) return null
          return { card, rate_bps: c.rule.rate_bps, how: ruleHow(c.rule), estimate: c.benefit, capped: c.benefit < c.raw }
        })
        .filter((o) => o !== null)
        .sort((a, b) => Number(b.estimate - a.estimate) || b.rate_bps - a.rate_bps)
      return { category, average, months: partial ? 0 : months.length, best: options[0] ?? null, options }
    })
    .filter((g) => g.average > 0n)
    .sort((a, b) => Number(b.average - a.average))
}

export function statementCheck(ws: BenefitWorkspace, today: string) {
  const book = benefitBook(ws, today)
  return ws.statements
    .filter((s) => s.start && s.end)
    .map((s) => {
      const months = new Set<string>()
      for (let m = s.start!.slice(0, 7); m <= s.end!.slice(0, 7); m = monthOffset(m, 1)) months.add(m)
      const estimate = [...months]
        .flatMap((m) => book.month(s.card_id, m).lines)
        .filter((e) => e.line.date >= s.start! && e.line.date <= s.end!)
        .reduce((v, e) => v + e.benefit, 0n)
      return { statement: s, estimate, actual: s.benefit === null ? null : BigInt(s.benefit) }
    })
    .sort((a, b) => b.statement.month.localeCompare(a.statement.month))
}

export function lifecycle(ws: BenefitWorkspace, month: string, today: string) {
  const book = benefitBook(ws, today)
  const range = Array.from({ length: 12 }, (_, i) => monthOffset(month, i - 11))
  return ws.cards.map((card) => {
    const latest = ws.terms.filter((x) => x.card_id === card.id).sort((a, b) => b.effective_from.localeCompare(a.effective_from) || b.version - a.version)[0]
    const t = termsAt(ws.terms, card.id, month === today.slice(0, 7) ? today : lastDay(month)) ?? latest ?? null
    const confirmed = ws.statements.filter((s) => s.card_id === card.id && range.includes(s.month) && s.benefit !== null)
    const confirmedSum = confirmed.reduce((v, s) => v + BigInt(s.benefit!), 0n)
    const estimated = range.filter((m) => !ws.ledger_start || ws.ledger_start <= lastDay(m)).reduce((v, m) => v + book.month(card.id, m).total, 0n)
    const value = confirmed.length ? confirmedSum : estimated
    const fee = t?.annual_fee ? BigInt(t.annual_fee) : null
    const recent = ws.lines.some((l) => l.card_id === card.id && l.date >= monthOffset(month, -2) + '-01' && BigInt(l.amount) > 0n)
    const alerts: string[] = []
    if (!latest) alerts.push('약관 미등록')
    else if (latest.effective_until) {
      const days = (Date.parse(latest.effective_until) - Date.parse(today)) / 86400000
      if (days < 0) alerts.push('약관 적용 종료')
      else if (days <= 30) alerts.push('약관 종료 D-' + days)
    }
    if (!recent) alerts.push('최근 3개월 이용 없음')
    const feeMonth = t?.fee_month ?? null
    if (fee && feeMonth && [Number(today.slice(5, 7)), (Number(today.slice(5, 7)) % 12) + 1].includes(feeMonth)) alerts.push(feeMonth + '월 연회비 청구 예정')
    if (fee && fee > 0n && value < fee) alerts.push('연회비 대비 혜택 점검')
    return { card, terms: t, fee, feeMonth, confirmed: confirmed.length, confirmedSum, estimated, value, basis: confirmed.length ? '명세서 확인' : '원장 추정', alerts }
  })
}

export const maxRules = 20
export function validateTerms(t: Omit<BenefitTerms, 'version'>, categories: Set<string>): string {
  const day = /^\d{4}-\d{2}-\d{2}$/
  if (!t.card_id) return '카드를 선택하세요.'
  if (!day.test(t.effective_from) || (t.effective_until && (!day.test(t.effective_until) || t.effective_until < t.effective_from))) return '적용 기간을 확인하세요.'
  if (!t.source.trim() || t.source.trim().length > 200) return '약관 출처를 200자 이내로 입력하세요.'
  if (t.annual_fee !== null && !isAmount(t.annual_fee)) return '연회비는 원 단위 숫자로 입력하세요.'
  if (t.fee_month !== null && !(Number.isInteger(t.fee_month) && t.fee_month >= 1 && t.fee_month <= 12)) return '연회비 청구월을 확인하세요.'
  if (!t.tiers.length || t.tiers.length > 5) return '실적 구간은 1~5개입니다.'
  for (const [i, tier] of t.tiers.entries()) {
    if (!isAmount(tier.min_prior) || (tier.cap !== null && !isAmount(tier.cap))) return '실적 구간 금액을 확인하세요.'
    if (i && BigInt(tier.min_prior) <= BigInt(t.tiers[i - 1].min_prior)) return '실적 구간 기준액은 오름차순이어야 합니다.'
  }
  if (!t.rules.length || t.rules.length > maxRules) return '혜택 규칙은 1~' + maxRules + '개입니다.'
  if ((t.notes?.length ?? 0) > 30 || t.notes?.some((n) => !n.trim() || n.length > 300)) return '계산에 넣지 않은 혜택은 30개까지, 하나에 300자 이내로 적어 주세요.'
  const labels = new Set<string>()
  for (const r of t.rules) {
    if (!r.label.trim() || r.label.trim().length > 40 || labels.has(r.label.trim())) return '혜택 이름은 40자 이내로 서로 다르게 입력하세요.'
    labels.add(r.label.trim())
    if (r.unit !== undefined && r.unit !== null) {
      if (!isAmount(r.unit) || BigInt(r.unit) < 10n || r.rate_bps !== 0 || r.flat) return '잔돈 할인 단위는 10원 이상이고, 혜택률이나 정액과 함께 쓸 수 없습니다.'
    } else if (r.flat !== undefined && r.flat !== null) {
      if (!isAmount(r.flat) || r.flat === '0' || r.rate_bps !== 0) return '건당 할인액은 1원 이상이고, 혜택률과 함께 쓸 수 없습니다.'
    } else if (!Number.isInteger(r.rate_bps) || r.rate_bps < 1 || r.rate_bps > 10000) return '혜택률은 0.01~100% 사이입니다.'
    if (!isAmount(r.min_purchase) || (r.cap !== null && !isAmount(r.cap))) return '혜택 규칙 금액을 확인하세요.'
    if (r.tier_caps && (r.tier_caps.length !== t.tiers.length || r.tier_caps.some((c) => c !== null && !isAmount(c))))
      return '구간별 규칙 한도를 확인하세요.'
    if ((r.max_benefit && (!isAmount(r.max_benefit) || r.max_benefit === '0')) || (r.min_prior && !isAmount(r.min_prior))) return '건당 최대 혜택과 규칙별 전월 실적을 확인하세요.'
    if ([r.per_day, r.per_month, r.per_year].some((n) => n !== null && n !== undefined && !(Number.isInteger(n) && n >= 1 && n <= 999)))
      return '횟수 제한은 1~999번 사이입니다.'
    if ((r.group ?? '').length > 40) return '함께 세는 묶음 이름은 40자 이내입니다.'
    if ([r.merchants, r.except].some((list) => list && (list.length > 60 || list.some((m) => !spellings(m).length || m.length > 60))))
      return '가맹점은 60곳까지, 이름은 60자 이내로 입력하세요.'
    if (r.category_ids.length > 20 || r.category_ids.some((c) => !categories.has(c))) return '혜택 업종을 다시 선택하세요.'
  }
  if (t.excluded.length > 50 || t.excluded.some((c) => !categories.has(c))) return '제외 업종을 다시 선택하세요.'
  return ''
}
