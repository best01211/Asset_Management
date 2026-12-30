import type { NextRequest } from 'next/server'
import { financeJson, requireFinanceUser } from '@/lib/finance-api'
import { placeGuide, placeText, reasonText, recommend } from '@/lib/card-benefits'
import type { BenefitWorkspace, Place } from '@/lib/card-benefits'
import { today } from '@/lib/local-finance'
import { isUuid } from '@/lib/supabase/pending-expenses'

// The Android "어떤 카드로 낼까요?" screen. The same estimate as the web card recommendation:
// registered terms and this month's ledger only, nothing is written. `places` answers it without asking anything:
// for the places the terms name, the card worth using there today.
const placeRow = (p: Place) => {
  const { title, names, how, condition, left } = placeText(p)
  return { title, names, how, condition, left, visits: p.visits, card_id: p.pick.card.id, card_name: p.pick.card.name }
}
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const category = params.get('category_id')
  const amount = params.get('amount') ?? '0'
  const merchant = (params.get('merchant') ?? '').trim()
  if ((category !== null && !isUuid(category)) || !/^(0|[1-9]\d{0,12})$/.test(amount) || merchant.length > 60) {
    return financeJson({ error: 'INVALID_INPUT' }, 400)
  }
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  const date = today()
  const { data, error } = await supabase.rpc('card_benefit_workspace', { p_month: date.slice(0, 7) + '-01' })
  if (error || !data) return financeJson({ error: 'CARD_BENEFIT_FAILED' }, 500)
  const ws = data as BenefitWorkspace

  const spent = new Map<string, bigint>()
  for (const row of ws.spending ?? []) {
    if (row.month.slice(0, 7) < date.slice(0, 7)) spent.set(row.category_id, (spent.get(row.category_id) ?? 0n) + BigInt(row.amount))
  }
  const categories = [...ws.categories].sort((a, b) => Number((spent.get(b.id) ?? 0n) - (spent.get(a.id) ?? 0n)))
  const results = BigInt(amount) > 0n
    ? recommend(ws, { category_id: category, merchant, amount: BigInt(amount), date }, date).map((item) => ({
      card_id: item.card.id,
      card_name: item.card.name,
      reason: item.reason,
      reason_text: reasonText[item.reason],
      benefit_minor: item.benefit.toString(),
      rate_bps: item.pays?.rate_bps ?? 0,
      flat_minor: item.pays?.flat ?? null,
      how: item.how,
      times_text: item.times ? `${item.times.per} ${item.times.of}번 중 ${item.times.left}번 남음` : null,
      min_purchase_minor: item.pays?.min_purchase ?? null,
      rule: item.rule,
      remaining_minor: item.remaining === null ? null : item.remaining.toString(),
      gap_minor: item.gap === null ? null : item.gap.toString(),
    }))
    : []
  const guide = placeGuide(ws, date)
  return financeJson({
    today: date,
    categories: categories.map(({ id, name }) => ({ id, name })),
    results,
    places: guide.places.map(placeRow),
    waiting: guide.waiting.map(placeRow),
    rest: guide.rest && placeRow({ names: ['그 밖의 모든 곳'], visits: 0, pick: { ...guide.rest, pays: null } }),
  })
}
