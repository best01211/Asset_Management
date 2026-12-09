import { financeJson, requireFinanceUser } from '@/lib/finance-api'
import { loanSummary, netWorth, type BalanceRow, type Loan, type LoanPayment } from '@/lib/assets'
import { holdings, replay, scale, type Book } from '@/lib/investment-book'
import { today } from '@/lib/local-finance'

// The Android 자산 screen: net worth, cash and bank balances, investment value and debts (card bills, loans),
// computed with the same functions as the web assets screen.
type AssetAccount = BalanceRow & { loan: boolean }

function investmentValue(book: Book | null): { value: bigint | null; at: string | null } {
  if (!book) return { value: null, at: null }
  try {
    const ledger = replay(book)
    const rows = holdings([...ledger.stocks, ...ledger.cash], book.quotes)
    const at = book.quotes.reduce<string | null>((latest, q) => !latest || q.at > latest ? q.at : latest, null)
    if (rows.some((row) => row.value === null)) return { value: null, at }
    const total = rows.reduce((sum, row) => sum + row.value!, 0n) + ledger.wonCash
    return { value: (total + scale / 2n) / scale, at }
  } catch {
    return { value: null, at: null }
  }
}

export async function GET() {
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  const [workspace, investments] = await Promise.all([
    supabase.rpc('asset_workspace'),
    supabase.rpc('read_investment_workspace'),
  ])
  if (workspace.error || !workspace.data) return financeJson({ error: 'ASSET_WORKSPACE_FAILED' }, 500)
  const ws = workspace.data as { accounts: AssetAccount[]; loans: Loan[]; payments: LoanPayment[] }
  const date = today()
  const invest = investmentValue(investments.error ? null : investments.data as Book)
  const worth = netWorth(ws.accounts, invest.value)
  const money = (v: bigint | null) => v === null ? null : v.toString()

  return financeJson({
    today: date,
    net_minor: worth.unknown.length ? null : worth.net.toString(),
    known_net_minor: worth.net.toString(),
    assets_minor: worth.assets.toString(),
    liabilities_minor: worth.liabilities.toString(),
    unknown: worth.unknown,
    cash_minor: worth.cash.toString(),
    investments_minor: money(worth.investments),
    investments_at: invest.at,
    accounts: ws.accounts.filter((a) => a.kind === 'asset').map((a) => ({ id: a.id, name: a.name, balance_minor: a.balance_minor })),
    cards_minor: worth.cards.toString(),
    loans_minor: worth.loans.toString(),
    debts: ws.accounts.filter((a) => a.kind === 'liability').map((a) => {
      const loan = a.loan ? ws.loans.find((l) => l.account_id === a.id) : undefined
      const summary = loan ? loanSummary(loan, ws.payments, date) : null
      return {
        id: a.id, name: a.name, kind: a.loan ? 'loan' : 'card', balance_minor: a.balance_minor,
        annual_rate: loan?.annual_rate ?? null,
        next_due: summary?.next?.due ?? null,
        next_minor: summary?.next ? summary.next.total.toString() : null,
      }
    }),
  })
}
