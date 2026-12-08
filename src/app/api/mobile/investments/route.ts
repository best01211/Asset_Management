import { financeJson, financeRpcError, requireFinanceUser } from '@/lib/finance-api'
import { holdings, replay, scale, sumKnown, type Book } from '@/lib/investment-book'
import { today } from '@/lib/local-finance'

// The Android 투자 screen: total value, each holding's value and return, and this year's dividends.
// Prices are refreshed with POST /api/investments/workspace { action: 'refresh' }.
const won = (v: bigint | null) => v === null ? null : ((v + scale / 2n) / scale).toString()

export async function GET() {
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  const { data, error } = await supabase.rpc('read_investment_workspace')
  if (error) return financeRpcError(error, 'INVESTMENTS_READ_FAILED')
  const book = data as Book
  const date = today()
  let ledger: ReturnType<typeof replay>, before: ReturnType<typeof replay>
  try {
    ledger = replay(book)
    const yearStart = date.slice(0, 4) + '-01-01T00:00:00+09:00'
    before = replay({ ...book, events: book.events.filter((e) => Date.parse(e.at) < Date.parse(yearStart)) })
  } catch {
    return financeJson({ error: 'INVESTMENT_BOOK_INVALID' }, 422)
  }
  const rows = holdings(ledger.stocks, book.quotes).sort((a, b) => Number((b.value ?? -1n) - (a.value ?? -1n)))
  const cashRows = holdings(ledger.cash, book.quotes)
  const stockValue = sumKnown(rows.map((r) => r.value))
  const cashValue = sumKnown(cashRows.map((r) => r.value))
  const total = stockValue === null || cashValue === null ? null : stockValue + cashValue + ledger.wonCash
  const cost = sumKnown(rows.map((r) => r.cost))
  const gain = stockValue !== null && cost !== null ? stockValue - cost : null
  const at = book.quotes.reduce<string | null>((latest, q) => !latest || q.at > latest ? q.at : latest, null)

  return financeJson({
    today: date,
    value_minor: won(total),
    cost_minor: won(cost),
    gain_minor: won(gain),
    gain_percent: gain !== null && cost !== null && cost > 0n ? Number(gain * 10000n / cost) / 100 : null,
    quotes_at: at,
    cash_minor: won(cashValue === null ? null : cashValue + ledger.wonCash),
    dividends_year_minor: won(ledger.dividends - before.dividends),
    dividends_count: book.events.filter((e) => !e.cancelled && e.kind === 'dividend' && e.at.slice(0, 4) === date.slice(0, 4)).length,
    holdings: rows.map((r) => ({
      key: r.id,
      symbol: r.symbol,
      name: r.name,
      currency: r.currency,
      quantity: (r.qty / scale).toString() + (r.qty % scale ? '.' + (r.qty % scale).toString().padStart(8, '0').replace(/0+$/, '') : ''),
      value_minor: won(r.value),
      cost_minor: won(r.cost),
      gain_minor: won(r.gain),
      gain_percent: r.percent === null ? null : Number(r.percent / (scale / 100n)) / 100,
    })),
  })
}
