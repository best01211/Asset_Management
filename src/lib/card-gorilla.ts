// One CardGorilla card at a time: its public card data, and a draft of benefit terms built from it.
// CardGorilla's API is not public, so every reader here checks shapes and returns null or [] instead of throwing.
// Nothing in this file talks to the network; the route handler does, and the client only sees parsed data.
import type { BenefitRule, BenefitTier } from './card-benefits'

export type GorillaKind = 'credit' | 'check' | 'other'
export type GorillaCard = { id: number; name: string; issuer: string; kind: GorillaKind; image_url: string | null; discontinued: boolean }
export type GorillaBenefit = { title: string; text: string; detail: string }
export type GorillaDetail = GorillaCard & {
  annual_fee: string | null
  annual_fee_text: string
  prior_month: string | null
  benefits: GorillaBenefit[]
}
export type GorillaIssuer = { id: number; name: string; aliases: string[] }

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const id = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 1e8 ? v : null)

/** Only https images from CardGorilla's CDN are kept, so the page never loads anything else from a stored link. */
export function imageUrl(v: unknown) {
  const url = str(obj(v)?.url)
  return /^https:\/\/[a-z0-9-]+\.cloudfront\.net\/card\/\d+\/[^\s"'<>]{1,300}$/i.test(url) ? url : null
}

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ', middot: '·', ldquo: '"', rdquo: '"', lsquo: "'", rsquo: "'", sim: '~' }
/** HTML from CardGorilla's editor as plain text: table cells and line breaks kept as separators. */
export function plainText(html: string) {
  return html
    .replace(/<p[^>]*data-f-id="pbf"[\s\S]*?<\/p>/gi, ' ')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(td|th)>/gi, ' | ')
    .replace(/<(br|\/p|\/div|\/li|\/tr|\/h\d)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#?\w+);/g, (m, e: string) => entities[e] ?? (/^#\d+$/.test(e) ? String.fromCodePoint(Number(e.slice(1))) : m))
    .replace(/Powered by Froala Editor/g, ' ')
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n[\n ]*/g, '\n')
    .trim()
}

const kindOf = (cate: unknown): GorillaKind => (cate === 'CRD' ? 'credit' : cate === 'CHK' ? 'check' : 'other')

function cardOf(v: unknown): GorillaCard | null {
  const c = obj(v)
  const cardId = id(c?.idx)
  const name = str(c?.name).trim()
  if (!c || !cardId || !name) return null
  return {
    id: cardId,
    name: plainText(name).slice(0, 100),
    issuer: plainText(str(c.corp_txt) || str(obj(c.corp)?.name)).slice(0, 40),
    kind: kindOf(c.cate),
    image_url: imageUrl(c.card_img),
    discontinued: c.is_discon === true,
  }
}

/** A card list response (`{ data: [...] }`). */
export function parseCardList(json: unknown): GorillaCard[] {
  const data = obj(json)?.data
  return Array.isArray(data) ? data.map(cardOf).filter((c): c is GorillaCard => !!c) : []
}

/** Won amounts as CardGorilla writes them: "15,000원", "3천원", "1만 5천원", "30만원". */
export function parseWon(text: string): bigint | null {
  const t = text.replace(/[,\s]/g, '')
  const m = t.match(/^(?:(\d+(?:\.\d+)?)만)?(?:(\d+)천)?(\d+)?원?$/)
  if (!m || (!m[1] && !m[2] && !m[3])) return null
  const value = Math.round(Number(m[1] ?? 0) * 10000) + Number(m[2] ?? 0) * 1000 + Number(m[3] ?? 0)
  return Number.isSafeInteger(value) ? BigInt(value) : null
}

/** One card's detail response, or null when it does not look like a card. */
export function parseCardDetail(json: unknown): GorillaDetail | null {
  const c = obj(json)
  const card = cardOf(c && { ...c, corp_txt: str(obj(c.corp)?.name) })
  if (!c || !card) return null
  const benefits: GorillaBenefit[] = []
  for (const raw of Array.isArray(c.key_benefit) ? c.key_benefit : []) {
    const b = obj(raw)
    if (!b) continue
    const title = plainText(str(b.title) || str(obj(b.cate)?.name)).slice(0, 40)
    const text = plainText(str(b.comment)).replace(/\s+/g, ' ').slice(0, 200)
    if (!text || /유의\s*사항/.test(title) || obj(b.cate)?.idx === 28) continue
    benefits.push({ title, text, detail: plainText(str(b.info)).slice(0, 3000) })
  }
  const feeText = plainText(str(c.annual_fee_detail) || str(c.annual_fee_basic)).slice(0, 400)
  const fees = [...plainText(str(c.annual_fee_basic) + ' ' + feeText).matchAll(/(\d{1,3}(?:,\d{3})+|\d{4,7})\s*원?/g)]
    .map((m) => parseWon(m[1]))
    .filter((v): v is bigint => v !== null && v <= 10_000_000n)
  const prior = typeof c.pre_month_money === 'number' && Number.isSafeInteger(c.pre_month_money) && c.pre_month_money >= 0 ? String(c.pre_month_money) : null
  return {
    ...card,
    annual_fee: fees.length ? String(fees.reduce((a, b) => (b < a ? b : a))) : null,
    annual_fee_text: feeText,
    prior_month: prior,
    benefits: benefits.slice(0, 30),
  }
}

// ---- Finding a card by name --------------------------------------------------------------------------------

/** Lowercase letters, digits and Hangul only, so "Hey Young" and "HeyYoung" compare equal. */
export const normalize = (s: string) => s.toLowerCase().replace(/[^0-9a-z가-힣]/g, '')
const generic = new Set(['카드', '체크', '체크카드', '신용', '신용카드', '은행', '뱅크', '증권', '페이', 'card', 'check', 'bank'])

/** Names a person may use for an issuer: "KB국민카드" → kb국민카드, kb국민, kb, 국민; "kbank" → k뱅크. */
export function issuerAliases(name: string, english = '') {
  const out = new Set<string>()
  const add = (s: string) => {
    const n = normalize(s)
    if (n.length >= 2 && !generic.has(n)) out.add(n)
  }
  add(name)
  const base = name.replace(/카드$|은행$/, '')
  add(base)
  for (const part of base.match(/[A-Za-z]+|[가-힣]+/g) ?? []) add(part)
  const eng = english.toLowerCase().replace(/\s+/g, '')
  if (eng.length >= 4) {
    add(eng)
    add(eng.replace(/bank$/, '뱅크').replace(/card$/, '카드'))
  }
  return [...out]
}

/** Issuers from the card_corps response, with aliases. */
export function parseIssuers(json: unknown): GorillaIssuer[] {
  return (Array.isArray(json) ? json : [])
    .map((v) => {
      const c = obj(v)
      const issuer = id(c?.idx)
      const name = plainText(str(c?.name)).slice(0, 40)
      return issuer && name ? { id: issuer, name, aliases: issuerAliases(name, str(c?.name_eng)) } : null
    })
    .filter((c): c is GorillaIssuer => !!c)
}

/** The issuer a card name mentions, by its longest alias. "HeyYoung 체크 (신한)" → 신한카드. */
export function findIssuer(query: string, issuers: GorillaIssuer[]) {
  const q = normalize(query)
  let best: { issuer: GorillaIssuer; length: number } | null = null
  for (const issuer of issuers) {
    for (const alias of issuer.aliases) {
      if (q.includes(alias) && (!best || alias.length > best.length)) best = { issuer, length: alias.length }
    }
  }
  return best?.issuer ?? null
}

/** Cards of one issuer ranked by how many words of the query they contain. */
export function rankCards(query: string, cards: GorillaCard[], kind: GorillaKind | null, issuer: GorillaIssuer | null, limit = 8) {
  const skip = new Set([...(issuer?.aliases ?? []), ...generic])
  const words = [...new Set(query.split(/[\s()[\]{}/·,|_+]+/).map(normalize).filter((w) => w.length >= 2 && !skip.has(w)))]
  const whole = normalize(query)
  return cards
    .map((card) => {
      const name = normalize(card.name)
      let score = 0
      for (const w of words) if (name.includes(w)) score += w.length * 2
      // Words of the card's own name the query mentions, as in "내일배움 신용카드" for "내일배움체크카드".
      for (const w of card.name.split(/[\s()[\]/·,]+/).map(normalize)) if (w.length >= 2 && !skip.has(w) && whole.includes(w)) score += w.length
      if (score > 0 && kind && card.kind === kind) score += 3
      if (score > 0 && !card.discontinued) score += 1
      return { card, score }
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || Number(a.card.discontinued) - Number(b.card.discontinued) || a.card.id - b.card.id)
    .slice(0, limit)
    .map((r) => r.card)
}

/** A CardGorilla card number or detail link typed in place of a name. */
export function cardIdFrom(query: string) {
  const m = query.trim().match(/^(?:https?:\/\/)?(?:www\.)?card-gorilla\.com\/card\/detail\/(\d{1,8})(?:[/?#].*)?$|^(\d{1,8})$/)
  const n = m ? Number(m[1] ?? m[2]) : 0
  return n > 0 ? n : null
}

// ---- Benefit draft -----------------------------------------------------------------------------------------

export type DraftRow = {
  key: string
  title: string
  text: string
  detail: string
  /** Why this benefit cannot become a rule; it is then kept as a note with its original wording. */
  problem: string | null
  /** Something the user should check in the converted rule. */
  hint: string | null
  rate_bps: number
  flat: string | null
  min_purchase: string
  cap: string | null
  /** Rule caps by prior-spend threshold (won → cap), when the detail lists them. */
  tier_caps: Map<string, string> | null
  exclude_installment: boolean
  exclude_overseas: boolean
  /** The text says every merchant ("국내외 가맹점"), so no category is needed. */
  everywhere: boolean
  /** Category ids whose names resemble the benefit, best first. */
  suggestions: string[]
}

const wonPattern = String.raw`\d[\d,]*(?:\.\d+)?\s*만?\s*(?:\d+\s*천)?\s*원|\d+\s*천\s*원`

/** "전월실적 30만원~50만원 : 3천원" lines: the lower threshold and the cap of each. */
export function tierCaps(detail: string) {
  const out = new Map<string, string>()
  const re = new RegExp(String.raw`전월\s*(?:이용\s*)?(?:실적|이용\s*금액)\s*(${wonPattern})\s*(?:이상)?\s*(?:[~∼～-]\s*(?:${wonPattern})\s*(?:미만)?)?\s*(?:이상)?\s*[:：|]?\s*(?:월\s*)?(?:최대\s*)?(${wonPattern})`, 'g')
  for (const m of detail.matchAll(re)) {
    const from = parseWon(m[1])
    const cap = parseWon(m[2])
    if (from !== null && cap !== null && cap > 0n && !out.has(String(from))) out.set(String(from), String(cap))
  }
  return out.size ? out : null
}

const amountIn = (text: string, re: RegExp) => {
  const m = text.match(re)
  return m ? parseWon(m[1]) : null
}

/** One CardGorilla benefit as a rule, as far as its text allows. */
export function draftRow(b: GorillaBenefit, index: number, categories: { id: string; name: string }[]): DraftRow {
  const all = b.text + '\n' + b.detail
  const rates = [...b.text.matchAll(/(\d{1,3}(?:\.\d{1,2})?)\s*%/g)].map((m) => Math.round(Number(m[1]) * 100)).filter((v) => v >= 1 && v <= 10000)
  const perUnit = /리터|ℓ|L당|원당|마일|포인트당/.test(b.text)
  const flatMatch = !rates.length && !perUnit ? b.text.match(new RegExp(String.raw`(최대\s*)?(${wonPattern})\s*(?:청구\s*|환급\s*)?(?:할인|캐시백|적립)`)) : null
  const flat = flatMatch && !flatMatch[1] ? parseWon(flatMatch[2]) : null
  let problem: string | null = null
  if (perUnit) problem = '리터·마일 같은 단위 혜택은 비율로 바꿀 수 없어요'
  else if (flatMatch?.[1]) problem = '최대 금액만 있어 혜택 크기를 알 수 없어요'
  else if (!rates.length && flat === null) problem = '비율이나 건당 금액을 찾지 못했어요'
  const overseasOnly = /해외/.test(b.text)
  const hints = [
    rates.length > 1 && new Set(rates).size > 1 && '비율이 여럿이라 첫 값을 넣었어요',
    flat !== null && !/건당|회당|1회|매회/.test(b.text) && '건당 정액으로 넣었어요. 횟수 제한이 있으면 한도로 맞춰 주세요',
    overseasOnly && '해외 결제 혜택이에요. 대상 업종을 확인해 주세요',
  ].filter((h): h is string => !!h)
  const minimum = [...all.matchAll(new RegExp(String.raw`(${wonPattern})\s*이상\s*(?:결제|이용|구매|승인)`, 'g'))]
    .find((m) => !/실적|이용\s*금액/.test(all.slice(Math.max(0, (m.index ?? 0) - 20), m.index)))
  const caps = tierCaps(b.detail)
  const monthCap = caps ? null : amountIn(b.detail, new RegExp(String.raw`월\s*(?:최대\s*)?(?:할인|적립|캐시백)?\s*한도\s*[:：]?\s*(${wonPattern})`))
  return {
    key: index + ':' + b.title,
    title: b.title,
    text: b.text,
    detail: b.detail,
    problem,
    hint: hints.join(' · ') || null,
    rate_bps: rates[0] ?? 0,
    flat: flat !== null && flat > 0n ? String(flat) : null,
    min_purchase: minimum ? String(parseWon(minimum[1]) ?? 0n) : '0',
    cap: monthCap !== null && monthCap > 0n ? String(monthCap) : null,
    tier_caps: caps,
    exclude_installment: /할부[^.\n]{0,20}(?:제외|미적용|불가|적용\s*안)/.test(all),
    exclude_overseas: !overseasOnly && /해외[^.\n]{0,20}(?:제외|미적용|불가|적용\s*안)/.test(all),
    everywhere: !overseasOnly && /(?:국내외|국내|모든|전)\s*가맹점/.test(b.text),
    suggestions: suggestCategories(b, categories),
  }
}

const bigrams = (s: string) => new Set(Array.from({ length: Math.max(s.length - 1, 0) }, (_, i) => s.slice(i, i + 2)))

/** Categories whose names look like the benefit's title or wording; nothing is hardcoded, so renamed categories still match. */
export function suggestCategories(b: Pick<GorillaBenefit, 'title' | 'text'>, categories: { id: string; name: string }[]) {
  const head = b.text.split(/\d/)[0]
  const words = [...b.title.split(/[/,·\s]+/), ...head.split(/[/,·\s()]+/)].map(normalize).filter((w) => w.length >= 2 && !generic.has(w))
  return categories
    .map((c) => {
      const name = normalize(c.name)
      let score = 0
      for (const part of c.name.split(/[·/,\s]+/).map(normalize).filter((p) => p.length >= 2)) {
        for (const w of words) {
          if (w === part) score += 10
          else if (w.includes(part) || part.includes(w)) score += 6
          else {
            const a = bigrams(w)
            const shared = [...bigrams(part)].filter((g) => a.has(g)).length
            if (shared) score += 3 * shared
          }
        }
      }
      return { id: c.id, score: name ? score : 0 }
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((r) => r.id)
}

/** Prior-spend tiers for the whole card: every threshold the benefits mention, or the card's prior-spend minimum. */
export function draftTiers(detail: Pick<GorillaDetail, 'prior_month'>, rows: DraftRow[]): BenefitTier[] {
  const thresholds = new Set<string>()
  for (const r of rows) for (const t of r.tier_caps?.keys() ?? []) thresholds.add(t)
  if (!thresholds.size) thresholds.add(detail.prior_month ?? '0')
  const sorted = [...thresholds].map(BigInt).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).slice(0, 5)
  return sorted.map((t) => ({ min_prior: String(t), cap: null }))
}

const shortLabel = (r: DraftRow) => r.text.replace(/\s*\([^)]*실적[^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || r.title

/** The rule a checked row becomes, on the given tiers; an empty category list means every merchant. */
export function ruleFromRow(r: DraftRow, categoryIds: string[], tiers: BenefitTier[]): BenefitRule {
  const caps = r.tier_caps
  const tierCaps = caps && tiers.length > 1 ? tiers.map((t) => caps.get(t.min_prior) ?? null) : null
  const single = caps && tiers.length === 1 ? (caps.get(tiers[0].min_prior) ?? [...caps.values()][0] ?? null) : r.cap
  return {
    label: shortLabel(r),
    category_ids: categoryIds,
    rate_bps: r.flat ? 0 : r.rate_bps,
    flat: r.flat,
    min_purchase: r.min_purchase,
    cap: tierCaps ? null : single,
    tier_caps: tierCaps && tierCaps.some((c) => c !== null) ? tierCaps : null,
    exclude_installment: r.exclude_installment,
    exclude_overseas: r.exclude_overseas,
  }
}

/** Labels made unique for the editor, which refuses duplicates. */
export function uniqueLabels(rules: BenefitRule[]) {
  const seen = new Map<string, number>()
  return rules.map((r) => {
    const n = (seen.get(r.label) ?? 0) + 1
    seen.set(r.label, n)
    return n === 1 ? r : { ...r, label: (r.label.slice(0, 36) + ' ' + n).trim() }
  })
}
