import { NextRequest, NextResponse } from 'next/server'
import { extractBenefits } from '@/lib/card-catalog-gpt'
import { parseCardPage, parseSitemap, type CatalogCard } from '@/lib/card-catalog'
import { createClient } from '@/lib/supabase/server'

// Monthly card benefit report: the user's card catalog, checked candidate terms and saved monthly reports.
// Refreshing reads only public CardGorilla card pages listed in its sitemap (allowed by its robots.txt), a small
// batch per request with a pause between pages, and re-reads a page only when its sitemap date changes.
export const maxDuration = 300

const site = 'https://www.card-gorilla.com'
const agent = 'Mozilla/5.0 (compatible; personal-finance-app/1.0; monthly card catalog)'
const batchSize = 25
const pauseMs = 300

function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

let sitemap: { at: number; list: ReturnType<typeof parseSitemap> } | null = null
async function cardList() {
  if (sitemap && Date.now() - sitemap.at < 3600_000) return sitemap.list
  const res = await fetch(site + '/sitemap-cards.xml', { headers: { 'User-Agent': agent }, signal: AbortSignal.timeout(20000) })
  if (!res.ok) throw Error('SITEMAP_' + res.status)
  const list = parseSitemap(await res.text())
  if (!list.length) throw Error('SITEMAP_EMPTY')
  sitemap = { at: Date.now(), list }
  return list
}

async function session() {
  const supabase = await createClient()
  if (!supabase) return { error: reply({ error: 'SUPABASE_NOT_CONFIGURED' }, 503) }
  const { data: { user }, error } = await supabase.auth.getUser()
  if (error || !user) return { error: reply({ error: 'UNAUTHORIZED' }, 401) }
  return { supabase }
}

export async function GET(request: NextRequest) {
  if (request.nextUrl.searchParams.get('view') !== 'workspace') return reply({ error: 'INVALID_INPUT' }, 400)
  const { supabase, error } = await session()
  if (error) return error
  const { data, error: rpcError } = await supabase.rpc('card_report_workspace')
  if (rpcError) return reply({ error: 'CARD_REPORT_FAILED' }, 500)
  return reply(data)
}

const validMonth = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v) && v >= '2000-01' && v <= '9998-12'
const validCategories = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length <= 100 && v.every((c) => typeof c === 'string' && c.trim().length > 0 && c.length <= 60)

async function refresh(supabase: NonNullable<Awaited<ReturnType<typeof createClient>>>, categories: string[]) {
  let list
  try { list = await cardList() } catch { return reply({ error: 'CATALOG_SOURCE_UNAVAILABLE' }, 502) }
  const { data: known, error } = await supabase.from('card_catalog').select('card_id,lastmod,available,extracted')
  if (error) return reply({ error: 'CARD_REPORT_FAILED' }, 500)
  const extract = Boolean(process.env.OPENAI_API_KEY)
  const mine = new Map((known ?? []).map((k) => [k.card_id as number, k]))
  const stale = (e: (typeof list)[number]) => {
    const k = mine.get(e.card_id)
    if (!k) return true
    if ((k.lastmod ? new Date(k.lastmod).toISOString() : null) !== e.lastmod) return true
    return extract && k.available && !k.extracted
  }
  const todo = list.filter(stale).sort((a, b) => b.card_id - a.card_id)
  const batch = todo.slice(0, batchSize)
  const cards: CatalogCard[] = []
  for (const [i, entry] of batch.entries()) {
    if (i) await sleep(pauseMs)
    const res = await fetch(site + '/card/detail/' + entry.card_id, { headers: { 'User-Agent': agent }, signal: AbortSignal.timeout(15000) }).catch(() => null)
    if (!res) continue
    if (res.status === 429 || res.status >= 500) break
    const page = res.ok ? parseCardPage(await res.text(), entry.card_id, entry.lastmod) : null
    cards.push({
      ...(page ?? { card_id: entry.card_id, name: '카드 ' + entry.card_id, issuer: '', kind: 'other' as const, summary: '', annual_fee: null, available: false, lastmod: entry.lastmod }),
      benefits: [],
      extracted: false,
    })
  }
  const readable = cards.filter((c) => c.available && c.summary)
  const found = await extractBenefits(readable, categories)
  if (found) for (const c of readable) { c.benefits = found.get(c.card_id) ?? []; c.extracted = found.has(c.card_id) }
  const remaining = todo.length - cards.length
  const { error: saveError } = await supabase.rpc('save_card_catalog', { p: cards, p_complete: remaining === 0 })
  if (saveError) return reply({ error: saveError.code?.startsWith('22') ? 'INVALID_INPUT' : 'CARD_REPORT_FAILED' }, saveError.code?.startsWith('22') ? 400 : 500)
  return reply({ saved: cards.length, remaining, total: list.length, extracted: Boolean(found) })
}

export async function POST(request: NextRequest) {
  let input: Record<string, unknown> | null
  try { input = await request.json() } catch { return reply({ error: 'INVALID_JSON' }, 400) }
  if (!input || typeof input !== 'object') return reply({ error: 'INVALID_INPUT' }, 400)
  const { supabase, error } = await session()
  if (error) return error
  if (input.action === 'refresh') {
    if (!validCategories(input.categories)) return reply({ error: 'INVALID_INPUT' }, 400)
    return refresh(supabase, input.categories.map((c) => c.trim()))
  }
  if (input.action === 'candidate') {
    const terms = input.terms as Record<string, unknown> | null
    if (typeof input.card_id !== 'number' || !Number.isInteger(input.card_id)
      || (terms !== null && (typeof terms !== 'object' || !Array.isArray(terms.rules) || !Array.isArray(terms.tiers)))) {
      return reply({ error: 'INVALID_INPUT' }, 400)
    }
    const { data, error: rpcError } = await supabase.rpc('save_card_benefit_candidate', { p_card_id: input.card_id, p_terms: terms })
    if (rpcError) return reply({ error: rpcError.message === 'CATALOG_CARD_NOT_FOUND' ? rpcError.message : 'CARD_REPORT_FAILED' }, rpcError.message === 'CATALOG_CARD_NOT_FOUND' ? 404 : 500)
    return reply({ saved: data })
  }
  if (input.action === 'report') {
    if (!validMonth(input.month) || !input.report || typeof input.report !== 'object') return reply({ error: 'INVALID_INPUT' }, 400)
    const { data, error: rpcError } = await supabase.rpc('save_card_benefit_report', { p_month: input.month + '-01', p_report: input.report })
    if (rpcError) return reply({ error: rpcError.code?.startsWith('22') ? 'INVALID_INPUT' : 'CARD_REPORT_FAILED' }, rpcError.code?.startsWith('22') ? 400 : 500)
    return reply({ report: data })
  }
  return reply({ error: 'INVALID_INPUT' }, 400)
}
