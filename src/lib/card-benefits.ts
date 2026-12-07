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
  cap: '월 한도 소진',
  refund: '환불 혜택 차감',
}
export type Performance = { amount: bigint | null; basis: 'override' | 'ledger' | 'partial' | 'unknown'; source?: string }
export type EvaluatedLine = { line: BenefitLine; reason: Reason; benefit: bigint; rate_bps: number; flat: string | null; rule: string; capped: boolean }
export type MonthResult = {
  month: string
  terms: BenefitTerms | null
  prior: Performance
  tier: number
  cap: bigint | null
  used: bigint
  total: bigint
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
  r.flat ? min(BigInt(r.flat), amount) : (amount * BigInt(r.rate_bps)) / 10000n
// The rule's own monthly cap at a tier: tier_caps[tier] when given, else cap.
export const ruleCap = (r: BenefitRule, tier: number) => {
  const c = r.tier_caps ? (r.tier_caps[tier] ?? null) : r.cap
  return c === null || c === undefined ? null : BigInt(c)
}
export type PurchaseKind = { installment?: boolean; overseas?: boolean }
const skips = (r: BenefitRule, kind: PurchaseKind) => (r.exclude_installment && kind.installment) || (r.exclude_overseas && kind.overseas)

// The matching rule worth the most on this purchase (by rate when no amount is given), or -1.
// Rules whose per-purchase minimum is met come first; if none is met, the best one is returned so the
// caller can report the minimum.
export function ruleFor(terms: BenefitTerms, category: string | null, amount?: bigint, kind: PurchaseKind = {}) {
  let best = -1
  const worth = (r: BenefitRule) => (amount === undefined ? BigInt(r.rate_bps) : ruleBenefit(r, amount))
  const meets = (r: BenefitRule) => amount === undefined || amount >= BigInt(r.min_purchase)
  terms.rules.forEach((r, i) => {
    const matches = r.category_ids.length ? !!category && r.category_ids.includes(category) : true
    if (!matches || skips(r, kind)) return
    const current = terms.rules[best]
    if (best < 0 || (meets(r) && !meets(current)) || (meets(r) === meets(current) && worth(r) > worth(current))) best = i
  })
  return best
}

// Why no rule applies: an installment or overseas exclusion on a rule that otherwise matches, else the category.
export function noRuleReason(terms: BenefitTerms, category: string | null, kind: PurchaseKind): Reason {
  const matching = terms.rules.filter((r) => (r.category_ids.length ? !!category && r.category_ids.includes(category) : true))
  if (matching.some((r) => r.exclude_installment && kind.installment)) return 'installment'
  if (matching.some((r) => r.exclude_overseas && kind.overseas)) return 'overseas'
  return 'category'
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
  const used = new Map<string, bigint>()
  let total = 0n,
    spent = 0n
  const lines: EvaluatedLine[] = []
  const own = ws.lines
    .filter((l) => l.card_id === card && l.date.startsWith(month))
    .sort((a, b) => a.date.localeCompare(b.date) || Number(BigInt(b.amount) > 0n) - Number(BigInt(a.amount) > 0n) || a.tx.localeCompare(b.tx))
  for (const line of own) {
    const amount = BigInt(line.amount)
    const result = (reason: Reason, benefit = 0n, rate_bps = 0, rule = '', capped = false, flat: string | null = null) =>
      lines.push({ line, reason, benefit, rate_bps, flat, rule, capped })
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
    const p = t === head ? headPrior : prior(t)
    if (tierWith(t, p) === null) { result('unknown_performance'); continue }
    const tier = tierOf(t, p)
    if (tier < 0) { result('prior_spend'); continue }
    if (line.category_id && t.excluded.includes(line.category_id)) { result('excluded'); continue }
    const r = ruleFor(t, line.category_id, amount, line)
    if (r < 0) { result(noRuleReason(t, line.category_id, line)); continue }
    const rule = t.rules[r]
    if (amount < BigInt(rule.min_purchase)) { result('min_purchase', 0n, rule.rate_bps, rule.label, false, rule.flat ?? null); continue }
    const raw = ruleBenefit(rule, amount)
    const ruleKey = rule.label
    const tierCap = t.tiers[tier].cap === null ? null : BigInt(t.tiers[tier].cap!) - spent
    const ownCap = ruleCap(rule, tier)
    const ruleLeft = ownCap === null ? null : ownCap - (used.get(ruleKey) ?? 0n)
    const benefit = [tierCap, ruleLeft].reduce<bigint>((v, c) => min(v, c === null ? null : c < 0n ? 0n : c), raw)
    used.set(ruleKey, (used.get(ruleKey) ?? 0n) + benefit)
    spent += benefit
    total += benefit
    result(benefit === 0n && raw > 0n ? 'cap' : 'eligible', benefit, rule.rate_bps, rule.label, benefit < raw, rule.flat ?? null)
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
    used: spent,
    total,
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
  rate_bps: number
  flat: string | null
  rule: string
  counts: boolean
  gap: bigint | null
  remaining: bigint | null
  terms: BenefitTerms | null
}

export function recommend(
  ws: BenefitWorkspace,
  input: { category_id: string | null; amount: bigint; date: string } & PurchaseKind,
  today: string,
): Recommendation[] {
  const book = benefitBook(ws, today)
  return ws.cards
    .map((card): Recommendation => {
      const res = book.month(card.id, input.date.slice(0, 7))
      const t = termsAt(ws.terms, card.id, input.date)
      const base = { card, benefit: 0n, rate_bps: 0, flat: null, rule: '', terms: t, counts: !!t && !(input.category_id && t.excluded.includes(input.category_id)) }
      const gapAfter = res.gap === null ? null : res.gap - (base.counts ? input.amount : 0n)
      const done = (reason: Reason, extra: Partial<Recommendation> = {}): Recommendation => ({ ...base, reason, gap: gapAfter, remaining: null, ...extra })
      if (!t) return done('no_terms')
      const p = t === res.terms ? res.prior : performance(ws, card.id, monthOffset(input.date.slice(0, 7), -1), t)
      const tier = tierWith(t, p)
      if (tier === null) return done('unknown_performance')
      if (tier < 0) return done('prior_spend')
      if (input.category_id && t.excluded.includes(input.category_id)) return done('excluded')
      const r = ruleFor(t, input.category_id, input.amount, input)
      if (r < 0) return done(noRuleReason(t, input.category_id, input))
      const rule = t.rules[r]
      if (input.amount < BigInt(rule.min_purchase)) return done('min_purchase', { rate_bps: rule.rate_bps, flat: rule.flat ?? null, rule: rule.label })
      const ruleUsed = res.lines.filter((e) => e.rule === rule.label && e.reason !== 'refund').reduce((v, e) => v + e.benefit, 0n)
      const tierLeft = t.tiers[tier].cap === null ? null : BigInt(t.tiers[tier].cap!) - res.used
      const ownCap = ruleCap(rule, tier)
      const ruleLeft = ownCap === null ? null : ownCap - ruleUsed
      const left = [tierLeft, ruleLeft].reduce<bigint | null>((v, c) => (c === null ? v : v === null || c < v ? (c < 0n ? 0n : c) : v), null)
      const benefit = min(ruleBenefit(rule, input.amount), left)
      return done(benefit === 0n ? 'cap' : 'eligible', { benefit, rate_bps: rule.rate_bps, flat: rule.flat ?? null, rule: rule.label, remaining: left })
    })
    .sort(
      (a, b) =>
        Number(b.benefit - a.benefit) ||
        Number(b.counts && (b.gap ?? -1n) >= 0n) - Number(a.counts && (a.gap ?? -1n) >= 0n) ||
        a.card.name.localeCompare(b.card.name, 'ko'),
    )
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
          if (!t || t.excluded.includes(category.id)) return null
          const r = ruleFor(t, category.id, average)
          const res = book.month(card.id, month)
          if (r < 0 || res.tier < 0) return null
          const rule = t.rules[r]
          // A flat rule pays per purchase; the monthly average stands in for one purchase here.
          const raw = ruleBenefit(rule, average)
          const estimate = min(min(raw, ruleCap(rule, res.tier)), res.cap)
          return { card, rate_bps: rule.rate_bps, flat: rule.flat ?? null, estimate, capped: estimate < raw }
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
  if (!t.rules.length || t.rules.length > 10) return '혜택 규칙은 1~10개입니다.'
  const labels = new Set<string>()
  for (const r of t.rules) {
    if (!r.label.trim() || r.label.trim().length > 40 || labels.has(r.label.trim())) return '혜택 이름은 40자 이내로 서로 다르게 입력하세요.'
    labels.add(r.label.trim())
    if (r.flat !== undefined && r.flat !== null) {
      if (!isAmount(r.flat) || r.flat === '0' || r.rate_bps !== 0) return '건당 할인액은 1원 이상이고, 혜택률과 함께 쓸 수 없습니다.'
    } else if (!Number.isInteger(r.rate_bps) || r.rate_bps < 1 || r.rate_bps > 10000) return '혜택률은 0.01~100% 사이입니다.'
    if (!isAmount(r.min_purchase) || (r.cap !== null && !isAmount(r.cap))) return '혜택 규칙 금액을 확인하세요.'
    if (r.tier_caps && (r.tier_caps.length !== t.tiers.length || r.tier_caps.some((c) => c !== null && !isAmount(c))))
      return '구간별 규칙 한도를 확인하세요.'
    if (r.category_ids.length > 20 || r.category_ids.some((c) => !categories.has(c))) return '혜택 업종을 다시 선택하세요.'
  }
  if (t.excluded.length > 50 || t.excluded.some((c) => !categories.has(c))) return '제외 업종을 다시 선택하세요.'
  return ''
}
