import { readDemoFinance, storageKey } from '@/lib/local-finance'
import { billsFor, outstandingAfter, paymentNumber } from '@/lib/card-installments'
import {
  available,
  monthOffset,
  remaining,
  sum,
  type Workspace,
  type Statement,
  type Line,
} from '@/lib/card-statements'

async function api(query: string, body?: unknown) {
  const res = await fetch(
    '/api/card-statements' + query,
    body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : { cache: 'no-store' },
  )
  const value = await res.json()
  if (!res.ok)
    throw Error(
      (
        {
          STATEMENT_EXISTS: '같은 카드와 납부월의 명세서가 있거나 다른 창에서 수정했습니다.',
          UNAUTHORIZED: '연결된 세션이 필요합니다.',
          MATCH_EXISTING_PAYMENT: '같은 출금 거래가 있습니다. 기존 거래를 선택하세요.',
          DUPLICATE_LINE: '이미 청구한 원거래와 회차가 중복됩니다.',
          STATEMENT_ALLOCATION_EXCEEDS_TOTAL: '배정 가능한 금액을 초과했습니다.',
        } as Record<string, string>
      )[value.error] || '명세서 요청을 처리하지 못했습니다. ' + value.error,
    )
  return value
}
export async function load(
  demo: boolean,
  month: string,
  analysis: boolean,
  lookup?: string,
): Promise<Workspace & { month: string }> {
  if (!demo)
    return api(
      '?view=workspace&month=' +
        month +
        (analysis ? '&analysis=1' : '') +
        (lookup ? '&id=' + encodeURIComponent(lookup) : ''),
    )
  const f = readDemoFinance(localStorage),
    rows = f.statements || [],
    payments = f.cardPayments || []
  const all = rows.map((s) => ({ ...s, paid: sum(payments.map((p) => p.links[s.id] || '0')).toString() }))
  if (lookup) month = rows.find((s) => s.id === lookup)?.month || month
  return {
    month,
    cycles: all.filter((s) => s.month < month).sort((a, b) => b.month.localeCompare(a.month)),
    accounts: f.accounts.map((a) => ({ ...a, kind: a.kind === 'credit' ? 'liability' : 'asset' })),
    rows: all.filter((s) => s.month === month),
    payments,
    history: all.filter(
      (s) => s.stage === 'confirmed' && s.month <= month && s.month >= monthOffset(month, -5),
    ),
    installments: billsFor(f.installmentPlans ?? [], month),
    future: (f.installmentPlans ?? []).reduce((total, plan) => total + outstandingAfter(plan, month), 0n).toString(),
  }
}
export async function sources(demo: boolean, s: Statement): Promise<Line[]> {
  if (!demo)
    return api(
      '?' +
        new URLSearchParams({ view: 'sources', month: s.month, card: s.card_id, start: s.start, end: s.end }),
    )
  // Like the connected sources: purchases in the period, plus installment purchases with a bill in this month.
  const f = readDemoFinance(localStorage)
  const planOf = (id: string) => f.installmentPlans?.find((plan) => plan.purchase_id === id)
  return f.purchases
    .filter((p) => p.status === 'approved' && p.accountId === s.card_id &&
      ((p.date >= s.start && p.date <= s.end) || (planOf(p.id) && paymentNumber(planOf(p.id)!, s.month) !== null)))
    .map((p) => {
      const plan = planOf(p.id)
      return {
        tx: p.id,
        kind: plan ? '할부' : '일시불',
        original: String(p.amount),
        amount: String(p.amount),
        merchant: p.merchant,
        date: p.date,
        round: '',
        ...(plan ? { outstanding: outstandingAfter(plan, s.month).toString() } : {}),
      } satisfies Line
    })
}
export type Action =
  | { action: 'save'; statement: Statement }
  | { action: 'allocate'; id: string; payment: string; amount: string }
  | {
      action: 'manual'
      id: string
      amount: string
      bank: string
      withdrawn: string
      at: string
      evidence: string
      method: string
      memo: string
      request: string
    }
export async function change(demo: boolean, action: Action) {
  if (!demo)
    return api(
      '',
      action.action === 'save'
        ? { ...action.statement, action: 'save' }
        : action.action === 'allocate'
          ? {
              action: 'allocate',
              statement_id: action.id,
              payment_id: action.payment,
              amount_minor: action.amount,
            }
          : action,
    )
  await navigator.locks.request(storageKey, async () => {
    const f = readDemoFinance(localStorage)
    const rows = (f.statements ||= []),
      payments = (f.cardPayments ||= [])
    if (action.action === 'save') {
      const s = action.statement,
        existing = rows.find((r) => r.card_id === s.card_id && r.month === s.month)
      if (
        (existing && existing.id !== s.id) ||
        (existing?.revision ?? 0) !== s.revision ||
        rows.some((r) => r.id !== s.id && s.hash && r.hash === s.hash)
      )
        throw Error('이미 등록했거나 다른 창에서 수정한 명세서입니다.')
      if (existing?.stage === 'confirmed' && s.stage !== 'confirmed')
        throw Error('확정 명세서의 상태를 확인하세요.')
      if (BigInt(s.billed) < sum(payments.map((p) => p.links[s.id] || '0')))
        throw Error('청구액이 납부액보다 작습니다.')
      if (existing) (f.statementRevisions ||= []).push(existing)
      const links = new Set<string>()
      for (const statement of [
        ...rows.filter(
          (r) =>
            r.id !== s.id && r.stage === 'confirmed' && s.stage === 'confirmed' && r.card_id === s.card_id,
        ),
        s,
      ]) {
        for (const l of statement.items.filter((l) => l.tx)) {
          const key = JSON.stringify([l.tx, l.kind, l.round])
          if (links.has(key)) throw Error('같은 원거래와 회차가 중복됩니다.')
          links.add(key)
        }
      }
      const next = { ...s, corrected: existing?.stage === 'confirmed', revision: s.revision + 1 }
      if (existing) rows[rows.indexOf(existing)] = next
      else rows.push(next)
    } else {
      const s = rows.find((r) => r.id === action.id && r.stage === 'confirmed')
      if (!s) throw Error('확정 명세서를 선택하세요.')
      if (action.action === 'manual' && !payments.some((p) => p.id === action.request)) {
        if (
          payments.some(
            (p) =>
              p.card_id === s.card_id &&
              p.bank === action.bank &&
              p.date === action.at.slice(0, 10) &&
              BigInt(p.amount) === BigInt(action.withdrawn),
          )
        )
          throw Error('같은 출금이 이미 있습니다. 기존 거래를 연결하세요.')
        payments.push({
          id: action.request,
          card_id: s.card_id,
          amount: action.withdrawn,
          bank: action.bank,
          date: action.at.slice(0, 10),
          method: action.method,
          evidence: action.evidence,
          memo: action.memo,
          links: {},
        })
      }
      const p = payments.find(
        (p) =>
          p.id === (action.action === 'manual' ? action.request : action.payment) && p.card_id === s.card_id,
      )
      if (!p) throw Error('납부 거래를 확인하세요.')
      const old = BigInt(p.links[s.id] || 0),
        amt = BigInt(action.amount),
        paid = sum(payments.map((p) => p.links[s.id] || '0'))
      if (amt < 0n || amt > available(p) + old || amt > remaining({ ...s, paid: String(paid) }) + old)
        throw Error('배정 가능한 금액을 초과했습니다.')
      if (amt) p.links[s.id] = action.amount
      else delete p.links[s.id]
    }
    localStorage.setItem(storageKey, JSON.stringify(f))
  })
}
