import { accountBalance, demoGroupBudgets, demoTotalBudget, postedIncomes, postedTransfers, readDemoFinance, today } from '@/lib/local-finance'
import { demoIncomeCategories, incomeBuckets, seoulDay } from '@/lib/income'
import { demoBook } from '../investments/portfolio-data'
import { annualSnapshot, normalizeClosing, shiftMonth } from '@/lib/period-analysis'
import { dayOf } from '@/lib/investment-book'
import type { Snapshot } from '@/lib/monthly-report'

type Saved = { version: number; created_at: string; snapshot: Snapshot }
export type Closing = {
  month: string
  latest_version: number
  current: Snapshot
  saved: Saved | null
  latest_changed?: boolean | null
  changed: boolean | null
}
function demoSnapshot(month: string): Snapshot {
  if (month.length === 4) {
    const months = Array.from({ length: 12 }, (_, i) => month + '-' + String(i + 1).padStart(2, '0')).filter(
      (m) => m <= today().slice(0, 7),
    )
    return annualSnapshot(
      months.map((m) => ({ month: m, snapshot: demoSnapshot(m), version: versions(m).length })),
    )
  }
  const f = readDemoFinance(localStorage),
    beforeEnd = (date: string) => date.slice(0, 7) <= month && date <= today()
  const approved = f.purchases.filter((p) => p.status === 'approved' && beforeEnd(p.date)),
    monthly = approved.filter((p) => p.date.startsWith(month))
  const spending = monthly.reduce((n, p) => n + BigInt(p.amount), 0n).toString()
  const knownPeriod = !!f.ledgerStartsOn && f.ledgerStartsOn.slice(0, 7) <= month
  const accounts = f.accounts
    .filter((a) => !a.openedOn || beforeEnd(a.openedOn))
    .map((a) => ({
      id: a.id,
      name: a.name,
      kind: a.kind === 'credit' ? ('liability' as const) : ('asset' as const),
      balance_minor: knownPeriod
        ? String(
            accountBalance(
              a,
              approved,
              f.cardPayments?.filter((p) => beforeEnd(p.date)),
              postedIncomes(f).filter((i) => beforeEnd(seoulDay(i.received_at))),
              postedTransfers(f).filter((t) => beforeEnd(t.date)),
            ),
          )
        : null,
    }))
  const categories = f.categories.map((c) => ({
    id: c.id,
    count: monthly.filter((p) => p.categoryId === c.id).length,
    name: c.name,
    spent_minor: monthly
      .filter((p) => p.categoryId === c.id)
      .reduce((n, p) => n + BigInt(p.amount), 0n)
      .toString(),
    amount_minor: null,
  }))
  const statements = (f.statements || [])
    .filter((s) => s.stage === 'confirmed' && s.month === month)
    .map((s) => {
      const paid = (f.cardPayments || []).reduce((n, p) => n + BigInt(p.links[s.id] || 0), 0n)
      return {
        card: f.accounts.find((a) => a.id === s.card_id)?.name || '카드',
        billed_minor: s.billed,
        paid_minor: String(paid),
        remaining_minor: String(BigInt(s.billed) - paid),
        benefit_minor: s.benefit ?? null,
      }
    })
  return {
    policy: 2,
    movements: [
      ...monthly.map((p) => ({
        account_id: p.accountId,
        kind: 'purchase_cash',
        amount: String(
          BigInt(p.amount) * (f.accounts.find((a) => a.id === p.accountId)?.kind === 'credit' ? 1n : -1n),
        ),
      })),
      ...(f.cardPayments || [])
        .filter((p) => p.date.startsWith(month) && beforeEnd(p.date))
        .flatMap((p) =>
          [p.bank, p.card_id].map((account_id) => ({
            account_id,
            kind: 'card_payment',
            amount: String(-BigInt(p.amount)),
          })),
        ),
      ...postedIncomes(f)
        .filter((i) => seoulDay(i.received_at).startsWith(month) && beforeEnd(seoulDay(i.received_at)))
        .map((i) => ({ account_id: i.account_id, kind: 'income', amount: i.amount_minor })),
    ],
    income: incomeBuckets(postedIncomes(f).filter((i) => beforeEnd(seoulDay(i.received_at))), demoIncomeCategories, month),
    opening: f.accounts
      .filter((a) => !a.openedOn || a.openedOn < month + '-01')
      .map((a) => ({
        id: a.id,
        name: a.name,
        kind: a.kind === 'credit' ? 'liability' : 'asset',
        balance_minor:
          f.ledgerStartsOn && f.ledgerStartsOn <= month + '-01'
            ? String(
                accountBalance(
                  a,
                  approved.filter((p) => p.date < month + '-01'),
                  f.cardPayments?.filter((p) => p.date < month + '-01'),
                  postedIncomes(f).filter((i) => seoulDay(i.received_at) < month + '-01'),
                  postedTransfers(f).filter((t) => t.date < month + '-01'),
                ),
              )
            : null,
      })),
    investment: (() => {
      const b = demoBook()
      return {
        accounts: b.accounts,
        events: b.events.filter((e) => dayOf(e.at).slice(0, 7) <= month),
        quotes: b.quotes.filter(
          (q) => dayOf(q.at).slice(0, 7) <= month && dayOf(q.at).slice(0, 7) >= shiftMonth(month, -1),
        ),
      }
    })(),
    ledger: {
      spending_minor: spending,
      gross_spending_minor: spending,
      refund_minor: '0',
      fee_minor: '0',
      categories: categories.map((c) => ({
        id: c.id,
        count: c.count,
        name: c.name,
        amount_minor: c.spent_minor,
      })),
    },
    budget: {
      total: {
        amount_minor:
          month === today().slice(0, 7)
            ? String(demoTotalBudget(f))
            : null,
      },
      groups: demoGroupBudgets(f, month)
        .filter((g) => g.spent || (month === today().slice(0, 7) && g.budget != null))
        .map((g) => ({
          name: g.name,
          amount_minor: month === today().slice(0, 7) && g.budget != null ? String(g.budget) : null,
          spent_minor: g.spent.toString(),
        })),
      categories,
    },
    accounts,
    known_net_assets_minor:
      knownPeriod && accounts.length
        ? String(
            accounts.reduce((n, a) => n + (a.kind === 'asset' ? 1n : -1n) * BigInt(a.balance_minor || 0), 0n),
          )
        : null,
    unknown_balance_count: accounts.filter((a) => a.balance_minor === null).length,
    statements,
  }
}
const key = (month: string) => 'asset-management:demo:monthly-closings:v1:' + month
function versions(month: string): Saved[] {
  return JSON.parse(localStorage.getItem(key(month)) || '[]')
}
async function api(url: string, options?: RequestInit): Promise<Closing> {
  const res = await fetch(url, { cache: 'no-store', ...options })
  const body = await res.json()
  if (!res.ok)
    throw Error(
      (
        {
          CLOSING_VERSION_CONFLICT: '다른 창에서 결산을 저장했습니다. 다시 조회하세요.',
          UNAUTHORIZED: '연결된 사용자 세션이 필요합니다.',
          CLOSING_MONTH_IN_PROGRESS: '종료된 달만 마감할 수 있습니다.',
        } as Record<string, string>
      )[body.error] || '결산을 조회하거나 저장할 수 없습니다.',
    )
  return normalizeClosing(body)
}
export async function read(demo: boolean, month: string, version: number | null): Promise<Closing> {
  if (!demo) return api('/api/monthly-closings?month=' + month + (version ? '&version=' + version : ''))
  const all = versions(month),
    saved = version ? all.find((v) => v.version === version) : all.at(-1),
    current = demoSnapshot(month)
  if (version && !saved) throw Error('해당 결산 버전을 찾을 수 없습니다.')
  return {
    month,
    current,
    saved: saved ?? null,
    latest_version: all.length,
    latest_changed: all.length ? JSON.stringify(all.at(-1)!.snapshot) !== JSON.stringify(current) : null,
    changed: saved ? JSON.stringify(saved.snapshot) !== JSON.stringify(current) : null,
  }
}
export async function closeMonth(demo: boolean, month: string, expected: number): Promise<Closing> {
  if (!demo)
    return api('/api/monthly-closings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ month, expected_version: expected }),
    })
  return navigator.locks.request(key(month), async () => {
    if (month >= today().slice(0, month.length)) throw Error('종료된 달만 마감할 수 있습니다.')
    const all = versions(month),
      state = await read(true, month, null)
    if (all.length !== expected) throw Error('다른 창에서 결산을 저장했습니다. 다시 조회하세요.')
    if (!state.saved || state.changed)
      localStorage.setItem(
        key(month),
        JSON.stringify([
          ...all,
          { snapshot: state.current, version: expected + 1, created_at: new Date().toISOString() },
        ]),
      )
    return read(true, month, null)
  })
}
