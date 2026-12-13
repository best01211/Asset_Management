import type { NextRequest } from 'next/server'
import { financeJson, financeRpcError, requireFinanceUser } from '@/lib/finance-api'
import { isUuid } from '@/lib/supabase/pending-expenses'
import { cardColumns, cardListColumns } from '@/lib/payment-cards'

export async function GET() {
  const { supabase, user, response } = await requireFinanceUser()
  if (!supabase) return response
  const list = (columns: string) => supabase.from('payment_cards').select(columns).eq('user_id', user.id).order('kind').order('name')
  const [listed, accounts] = await Promise.all([
    list(cardListColumns),
    supabase.from('financial_accounts').select('id,name,kind').eq('user_id', user.id).eq('currency', 'KRW')
      .eq('kind', 'asset').eq('active', true).order('name'),
  ])
  // Until the CardGorilla link columns exist (migration not applied yet), list the cards without them.
  const cards = listed.error?.code === '42703' ? await list(cardColumns) : listed
  if (cards.error || accounts.error) return financeJson({ error: 'PAYMENT_CARDS_READ_FAILED' }, 500)
  return financeJson({ cards: cards.data, accounts: accounts.data })
}

export async function POST(request: NextRequest) {
  let input: Record<string, unknown> | null
  try { input = await request.json() } catch { return financeJson({ error: 'INVALID_JSON' }, 400) }
  const optional = (value: unknown) => value === null || value === undefined || value === '' || isUuid(value)
  if (!input || typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 100
    || (input.kind !== 'check' && input.kind !== 'credit') || typeof input.active !== 'boolean'
    || !optional(input.id) || !optional(input.account_id) || !optional(input.settlement_account_id)
    || (input.kind === 'check' && !isUuid(input.account_id))) return financeJson({ error: 'INVALID_INPUT' }, 400)
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  const { data, error } = await supabase.rpc('save_payment_card', {
    p: {
      id: input.id || null, name: input.name.trim(), kind: input.kind, active: input.active,
      account_id: input.kind === 'check' ? input.account_id : null,
      settlement_account_id: input.kind === 'credit' ? input.settlement_account_id || null : null,
    },
  })
  if (error?.message === 'CARD_IN_USE') return financeJson({ error: error.message }, 409)
  return error ? financeRpcError(error, 'PAYMENT_CARD_SAVE_FAILED') : financeJson({ id: data })
}
