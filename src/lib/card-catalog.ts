// Monthly card benefit report: what each owned card gave last month, and which public cards might give more.
// Catalog cards come from public CardGorilla pages, which show only a benefit summary and the annual fee, so their
// figures are upper bounds that ignore monthly caps and prior-spend conditions. A candidate whose terms the user
// checked is evaluated exactly with the owned-card engine.
import { benefitBook, monthOffset, type BenefitLine, type BenefitTerms, type BenefitWorkspace } from './card-benefits'

export type CatalogBenefit = { category: string | null; rate_bps: number; label: string }
export type CatalogCard = {
  card_id: number
  name: string
  issuer: string
  kind: 'credit' | 'check' | 'other'
  summary: string
  annual_fee: string | null
  available: boolean
  lastmod: string | null
  benefits: CatalogBenefit[]
  extracted: boolean
}
export type Candidate = { card_id: number; terms: Omit<BenefitTerms, 'card_id' | 'version'>; saved_at?: string }
export type ReportPick = {
  card_id: number
  name: string
  issuer: string
  kind: CatalogCard['kind']
  annual_fee: string | null
  benefit: string
  fee_month: string
  net: string
  diff: string
  confirmed: boolean
  lines: { label: string; spend: string; rate_bps: number | null; benefit: string; note?: string }[]
}
export type CardBenefitReport = {
  month: string
  created_at: string
  catalog_refreshed_at: string | null
  compared: number
  spend: string
  received: string
  cards: { name: string; spend: string; benefit: string; missed: string; note: string }[]
  categories: { name: string; amount: string; share_bps: number }[]
  picks: ReportPick[]
}
export type ReportWorkspace = {
  refreshed_at: string | null
  catalog: CatalogCard[]
  candidates: Candidate[]
  reports: { month: string; report: CardBenefitReport }[]
}

// Rates above this are almost always single-merchant offers with small caps, so the upper bound leaves them out.
export const broadRateLimit = 1000
export const allMerchants = '전체'
const won = (v: bigint) => v.toLocaleString('ko-KR') + '원'

/** Card ids and last-modified times from CardGorilla's card sitemap. */
export function parseSitemap(xml: string) {
  const out: { card_id: number; lastmod: string | null }[] = []
  for (const block of xml.match(/<url>[\s\S]*?<\/url>/g) ?? []) {
    const id = block.match(/<loc>\s*https:\/\/www\.card-gorilla\.com\/card\/detail\/(\d{1,8})\s*<\/loc>/)
    if (!id) continue
    const mod = block.match(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/)
    out.push({ card_id: Number(id[1]), lastmod: mod && !Number.isNaN(Date.parse(mod[1])) ? new Date(mod[1]).toISOString() : null })
  }
  return out
}

const decode = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

/** The product facts a public card page carries in its schema.org JSON-LD, or null when the page has none. */
export function parseCardPage(html: string, cardId: number, lastmod: string | null): Omit<CatalogCard, 'benefits' | 'extracted'> | null {
  for (const m of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)) {
    let doc: unknown
    try { doc = JSON.parse(m[1]) } catch { continue }
    const graph = (doc as { '@graph'?: unknown[] })['@graph'] ?? [doc]
    const product = graph.find((g) => (g as { '@type'?: string })?.['@type'] === 'Product') as
      | { name?: string; description?: string; brand?: { name?: string }; category?: string; offers?: { lowPrice?: number; availability?: string } }
      | undefined
    if (!product?.name) continue
    const fee = product.offers?.lowPrice
    return {
      card_id: cardId,
      name: decode(product.name.replace(/\s*\|\s*카드고릴라\s*$/, '')).trim().slice(0, 120),
      issuer: decode(product.brand?.name ?? '').trim().slice(0, 60),
      kind: product.category === '신용' ? 'credit' : product.category === '체크' ? 'check' : 'other',
      summary: decode((product.description ?? '').replace(/\s*\|[^|]*$/, '')).trim().slice(0, 600),
      annual_fee: typeof fee === 'number' && Number.isInteger(fee) && fee >= 0 && fee <= 100000000 ? String(fee) : null,
      available: !product.offers?.availability || /InStock/.test(product.offers.availability),
      lastmod,
    }
  }
  return null
}

/** Checks extracted benefits against the user's category names; anything else is dropped. */
export function cleanBenefits(raw: unknown, categories: string[]): CatalogBenefit[] {
  if (!Array.isArray(raw)) return []
  const names = new Set(categories)
  return raw
    .flatMap((b) => {
      const v = b as { category?: unknown; rate_pct?: unknown; label?: unknown }
      const pct = typeof v.rate_pct === 'number' ? v.rate_pct : Number(v.rate_pct)
      const bps = Math.round(pct * 100)
      const category = v.category === allMerchants || v.category === null ? null : String(v.category ?? '')
      if (!Number.isFinite(bps) || bps < 1 || bps > 10000 || (category !== null && !names.has(category))) return []
      return [{ category, rate_bps: bps, label: String(v.label ?? '').trim().slice(0, 60) || (category ?? allMerchants) + ' ' + pct + '%' }]
    })
    .slice(0, 20)
}

// Last month's spending by category, from every confirmed expense, with card purchases kept as their own lines.
function spendingOf(ws: BenefitWorkspace, month: string) {
  const byCategory = new Map<string, bigint>()
  for (const s of ws.spending) if (s.month === month) byCategory.set(s.category_id, (byCategory.get(s.category_id) ?? 0n) + BigInt(s.amount))
  return byCategory
}

// Purchases of `month` and the month before, moved onto one virtual card: card lines as they are, and the rest of
// each category's spending as one line, so a candidate's caps, tiers and minimums can run on the real engine.
function virtualLines(ws: BenefitWorkspace, card: string, months: string[]): BenefitLine[] {
  const out: BenefitLine[] = []
  for (const month of months) {
    const own = ws.lines.filter((l) => l.date.startsWith(month))
    const onCards = new Map<string, bigint>()
    for (const l of own) {
      out.push({ ...l, tx: card + ':' + l.tx, card_id: card, original: l.original ? card + ':' + l.original : null })
      if (l.category_id) onCards.set(l.category_id, (onCards.get(l.category_id) ?? 0n) + BigInt(l.amount))
    }
    for (const [category, amount] of spendingOf(ws, month)) {
      const rest = amount - (onCards.get(category) ?? 0n)
      if (rest > 0n) out.push({ tx: card + ':rest:' + month + ':' + category, card_id: card, date: month + '-15', merchant: '그 외 결제', category_id: category, amount: String(rest) })
    }
  }
  return out
}

const feePerMonth = (fee: string | null) => (fee ? (BigInt(fee) + 11n) / 12n : 0n)

/** Builds the report for `month` (the month just ended). */
export function buildReport(ws: BenefitWorkspace, rw: Pick<ReportWorkspace, 'catalog' | 'candidates' | 'refreshed_at'>, month: string, today: string, now: string): CardBenefitReport {
  const book = benefitBook(ws, today)
  const name = (id: string) => ws.categories.find((c) => c.id === id)?.name ?? '미분류'
  const cards = ws.cards.map((card) => {
    const r = book.month(card.id, month)
    const spend = ws.lines.filter((l) => l.card_id === card.id && l.date.startsWith(month)).reduce((v, l) => v + BigInt(l.amount), 0n)
    let missed = 0n
    for (const e of r.lines) {
      if (!e.capped) continue
      const amount = BigInt(e.line.amount)
      const raw = e.flat ? (BigInt(e.flat) < amount ? BigInt(e.flat) : amount) : (amount * BigInt(e.rate_bps)) / 10000n
      missed += raw - e.benefit
    }
    const note = !r.terms ? '약관 미등록' : r.tier < 0 ? '전월 실적 미달' : r.cap !== null && r.used >= r.cap ? '월 한도 ' + won(r.cap) + ' 다 씀' : ''
    return { name: card.name, spend, benefit: r.total, missed, note }
  })
  const received = cards.reduce((v, c) => v + c.benefit, 0n)
  const spending = spendingOf(ws, month)
  const spend = [...spending.values()].reduce((v, a) => v + a, 0n)
  const top = [...spending].filter(([, a]) => a > 0n).sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : 0))
  const categories = top.slice(0, 3).map(([id, amount]) => ({ name: name(id), amount: String(amount), share_bps: spend > 0n ? Number((amount * 10000n) / spend) : 0 }))

  const candidates = new Map(rw.candidates.map((c) => [c.card_id, c]))
  const picks: ReportPick[] = []
  for (const card of rw.catalog) {
    if (!card.available) continue
    const candidate = candidates.get(card.card_id)
    let benefit = 0n
    let fee = feePerMonth(card.annual_fee)
    let lines: ReportPick['lines'] = []
    if (candidate && !Array.isArray(candidate.terms?.rules)) continue
    if (candidate) {
      const id = 'catalog:' + card.card_id
      const terms: BenefitTerms = { ...candidate.terms, card_id: id, version: 1, effective_from: '1900-01-01', effective_until: null }
      const virtual: BenefitWorkspace = { ...ws, cards: [{ id, name: card.name }], terms: [terms], lines: virtualLines(ws, id, [monthOffset(month, -1), month]), overrides: [] }
      const r = benefitBook(virtual, today).month(id, month)
      benefit = r.total
      fee = feePerMonth(candidate.terms.annual_fee ?? card.annual_fee)
      const byRule = new Map<string, { spend: bigint; benefit: bigint; rate: number | null }>()
      for (const e of r.lines) {
        const key = e.rule || '혜택 없음'
        const v = byRule.get(key) ?? { spend: 0n, benefit: 0n, rate: e.flat ? null : e.rate_bps || null }
        v.spend += BigInt(e.line.amount)
        v.benefit += e.benefit
        byRule.set(key, v)
      }
      lines = [...byRule].map(([label, v]) => ({ label, spend: String(v.spend), rate_bps: v.rate, benefit: String(v.benefit) }))
      if (r.tier < 0) lines.push({ label: '전월 실적 조건', spend: '0', rate_bps: null, benefit: '0', note: '미달 · 혜택 없음' })
    } else {
      if (!card.benefits.length) continue
      for (const [id, amount] of top) {
        const cname = name(id)
        const best = card.benefits
          .filter((b) => b.rate_bps <= broadRateLimit && (b.category === null || b.category === cname))
          .sort((a, b) => b.rate_bps - a.rate_bps)[0]
        if (!best) continue
        const value = (amount * BigInt(best.rate_bps)) / 10000n
        benefit += value
        lines.push({ label: cname + ' · ' + best.label, spend: String(amount), rate_bps: best.rate_bps, benefit: String(value) })
      }
    }
    const net = benefit - fee
    picks.push({
      card_id: card.card_id, name: card.name, issuer: card.issuer, kind: card.kind, annual_fee: card.annual_fee,
      benefit: String(benefit), fee_month: String(fee), net: String(net), diff: String(net - received), confirmed: !!candidate, lines,
    })
  }
  const ranked = picks.sort((a, b) => (BigInt(b.diff) > BigInt(a.diff) ? 1 : BigInt(b.diff) < BigInt(a.diff) ? -1 : a.card_id - b.card_id))
  const better = ranked.filter((p) => BigInt(p.diff) > 0n)
  const shown = [...better.slice(0, 5), ...ranked.filter((p) => p.confirmed && !better.slice(0, 5).includes(p))]

  return {
    month,
    created_at: now,
    catalog_refreshed_at: rw.refreshed_at,
    compared: rw.catalog.filter((c) => c.available && (c.benefits.length || candidates.has(c.card_id))).length,
    spend: String(spend),
    received: String(received),
    cards: cards.map((c) => ({ name: c.name, spend: String(c.spend), benefit: String(c.benefit), missed: String(c.missed), note: c.note })),
    categories,
    picks: shown,
  }
}

/** Starting terms for checking a catalog card: its extracted rates as rules, no caps or prior-spend conditions yet. */
export function draftTerms(card: CatalogCard, categories: { id: string; name: string }[], today: string): BenefitTerms {
  const rules = card.benefits
    .map((b) => ({ b, ids: b.category === null ? [] : categories.filter((c) => c.name === b.category).map((c) => c.id) }))
    .filter(({ b, ids }) => b.category === null || ids.length)
    .slice(0, 10)
    .map(({ b, ids }, i) => ({ label: (b.label || '혜택 ' + (i + 1)).slice(0, 40), category_ids: ids, rate_bps: b.rate_bps, min_purchase: '0', cap: null }))
  const unique = rules.filter((r, i) => rules.findIndex((x) => x.label === r.label) === i)
  return {
    card_id: 'catalog:' + card.card_id,
    version: 0,
    effective_from: today,
    effective_until: null,
    source: '카드고릴라 ' + card.card_id + ' 요약에서 자동 정리',
    annual_fee: card.annual_fee,
    fee_month: null,
    excluded: [],
    tiers: [{ min_prior: '0', cap: null }],
    rules: unique.length ? unique : [{ label: '기본 혜택', category_ids: [], rate_bps: 100, min_purchase: '0', cap: null }],
  }
}
