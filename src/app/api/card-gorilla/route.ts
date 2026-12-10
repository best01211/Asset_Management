import type { NextRequest } from 'next/server'
import { financeJson, financeRpcError, requireFinanceUser } from '@/lib/finance-api'
import { isUuid } from '@/lib/supabase/pending-expenses'
import { cardIdFrom, findIssuer, imageUrl, rankCards, type GorillaKind } from '@/lib/card-gorilla'
import { cardDetail, issuerCards, issuers, SourceError } from '@/lib/card-gorilla-source'

// Looks up one card on CardGorilla when the user registers or picks a card: candidates by name within one issuer,
// then that one card's details. Signed-in users only, so this is not an open proxy; nothing about the user is sent.
// A CardGorilla failure is a 502 with SOURCE_UNAVAILABLE, and the screens fall back to manual entry.

const unavailable = () => financeJson({ error: 'SOURCE_UNAVAILABLE' }, 502)
const validId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 1e8
// The reload button skips the cache; one fresh read per card a minute is plenty.
const freshAt = new Map<number, number>()
function allowFresh(id: number) {
  const now = Date.now()
  if ((freshAt.get(id) ?? 0) > now - 60_000) return false
  freshAt.set(id, now)
  if (freshAt.size > 500) freshAt.clear()
  return true
}

async function search(query: string, kind: GorillaKind | null, chosen: number | null) {
  const all = await issuers()
  const list = all.map(({ id, name }) => ({ id, name }))
  const direct = cardIdFrom(query)
  if (direct) {
    const card = await cardDetail(direct)
    return { issuer: null, issuers: list, cards: card ? [card] : [] }
  }
  const issuer = chosen ? (all.find((i) => i.id === chosen) ?? null) : findIssuer(query, all)
  if (!issuer) return { issuer: null, issuers: list, cards: [] }
  const cards = await issuerCards(issuer.id)
  let found = rankCards(query, cards, kind, issuer)
  // A small issuer is easier to browse than to guess.
  if (!found.length && cards.length <= 20) found = cards.filter((c) => !kind || c.kind === kind).sort((a, b) => Number(a.discontinued) - Number(b.discontinued))
  return { issuer: { id: issuer.id, name: issuer.name }, issuers: list, cards: found }
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const query = (params.get('q') ?? '').trim()
  const id = Number(params.get('id'))
  const kind = params.get('kind')
  const issuer = params.get('issuer') ? Number(params.get('issuer')) : null
  if (params.has('id') ? !validId(id) : !query || query.length > 100 || (kind !== null && kind !== 'check' && kind !== 'credit')
    || (issuer !== null && !validId(issuer))) return financeJson({ error: 'INVALID_INPUT' }, 400)
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  try {
    if (!params.has('id')) return financeJson(await search(query, kind as GorillaKind | null, issuer))
    const card = await cardDetail(id, params.get('fresh') === '1' && allowFresh(id))
    return card ? financeJson({ card }) : financeJson({ error: 'GORILLA_CARD_NOT_FOUND' }, 404)
  } catch (error) {
    if (error instanceof SourceError) return unavailable()
    throw error
  }
}

// Links a card to a CardGorilla product (or clears the link with gorilla_id null). The image link is read from
// CardGorilla again here; if it cannot be reached, the image the user saw in the candidates is used, and the database
// accepts only CardGorilla's own image links either way.
export async function POST(request: NextRequest) {
  let input: Record<string, unknown> | null
  try { input = await request.json() } catch { return financeJson({ error: 'INVALID_JSON' }, 400) }
  if (!input || !isUuid(input.card_id) || (input.gorilla_id !== null && !validId(input.gorilla_id))) return financeJson({ error: 'INVALID_INPUT' }, 400)
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  let image: string | null = null
  let card = null
  if (input.gorilla_id !== null) {
    try {
      card = await cardDetail(input.gorilla_id, input.fresh === true && allowFresh(input.gorilla_id))
      if (!card) return financeJson({ error: 'GORILLA_CARD_NOT_FOUND' }, 404)
      image = card.image_url
    } catch (error) {
      if (!(error instanceof SourceError)) throw error
      if (input.fresh === true) return unavailable()
      image = imageUrl({ url: input.image_url })
    }
  }
  const { error } = await supabase.rpc('link_payment_card_gorilla', { p_card_id: input.card_id, p_gorilla_id: input.gorilla_id, p_image_url: image })
  if (error) return financeRpcError(error, 'CARD_LINK_FAILED')
  return financeJson({ gorilla_id: input.gorilla_id, image_url: image, card })
}
