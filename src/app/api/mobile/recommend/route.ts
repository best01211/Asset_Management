import type { NextRequest } from 'next/server'
import { financeJson, requireFinanceUser } from '@/lib/finance-api'
import { reasonText, recommend } from '@/lib/card-benefits'
import type { BenefitWorkspace } from '@/lib/card-benefits'
import { today } from '@/lib/local-finance'
import { isUuid } from '@/lib/supabase/pending-expenses'

// The Android "어떤 카드로 낼까요?" screen. The same estimate as the web card recommendation:
// registered terms and this month's ledger only, nothing is written.
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const category = params.get('category_id')
  const amount = params.get('amount') ?? '0'
  if ((category !== null && !isUuid(category)) || !/^(0|[1-9]\d{0,12})$/.test(amount)) {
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
    ? recommend(ws, { category_id: category, amount: BigInt(amount), date }, date).map((item) => ({
      card_id: item.card.id,
      card_name: item.card.name,
      reason: item.reason,
      reason_text: reasonText[item.reason],
      benefit_minor: item.benefit.toString(),
      rate_bps: item.rate_bps,
      flat_minor: item.flat,
      rule: item.rule,
      remaining_minor: item.remaining === null ? null : item.remaining.toString(),
      gap_minor: item.gap === null ? null : item.gap.toString(),
    }))
    : []
  return financeJson({ today: date, categories: categories.map(({ id, name }) => ({ id, name })), results })
}
