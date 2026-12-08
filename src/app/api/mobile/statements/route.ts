import type { NextRequest } from 'next/server'
import { financeJson, requireFinanceUser } from '@/lib/finance-api'
import { paymentStatus, remaining, stageName, type Workspace } from '@/lib/card-statements'
import type { CardInstallment } from '@/lib/card-installments'
import { today } from '@/lib/local-finance'
import { isBudgetMonth } from '@/lib/monthly-budget'

// The Android 카드 명세서·할부 screen: each card's bill for the month with its stage and payment state,
// and the installments billed that month. "납부했어요" posts POST /api/card-statements { action: 'manual' }.
export async function GET(request: NextRequest) {
  const date = today()
  const month = request.nextUrl.searchParams.get('month') ?? date.slice(0, 7)
  if (!isBudgetMonth(month)) return financeJson({ error: 'INVALID_INPUT' }, 400)
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  const [workspace, cards] = await Promise.all([
    supabase.rpc('statement_workspace', { p_month: month + '-01', p_analysis: false }),
    supabase.from('payment_cards').select('id,settlement_account_id').eq('kind', 'credit'),
  ])
  if (workspace.error || !workspace.data) return financeJson({ error: 'STATEMENT_READ_FAILED' }, 500)
  // statement_workspace carries the month's list_card_installments rows as they are.
  const ws = workspace.data as Omit<Workspace, 'installments'> & { installments: CardInstallment[] }
  const name = (id: string) => ws.accounts.find((a) => a.id === id)?.name ?? null
  const settlement = new Map((cards.data ?? []).map((c) => [c.id, c.settlement_account_id as string | null]))

  return financeJson({
    month,
    today: date,
    statements: ws.rows.filter((s) => s.month.slice(0, 7) === month).map((s) => ({
      id: s.id, card_id: s.card_id, card: name(s.card_id) ?? '카드', start: s.start, end: s.end, due: s.due,
      stage: s.stage, stage_label: stageName(s), status_label: paymentStatus(s, date),
      billed_minor: s.billed, paid_minor: s.paid, remaining_minor: remaining(s).toString(), benefit_minor: s.benefit ?? null,
      bank_id: s.bank_id || settlement.get(s.card_id) || null,
    })),
    installments: ws.installments.map((i) => ({
      id: i.purchase_id, merchant: i.merchant, card: i.account_name, number: i.payment_number, count: i.payment_count,
      amount_minor: i.needs_review ? null : (BigInt(i.principal_minor ?? '0') + BigInt(i.fee_minor ?? '0')).toString(),
    })),
    accounts: ws.accounts.filter((a) => a.kind === 'asset').map(({ id, name }) => ({ id, name })),
  })
}
