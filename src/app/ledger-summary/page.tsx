import type { Metadata } from 'next'
import { formatSeoulTime, formatWon } from '@/lib/format-finance'
import { createClient } from '@/lib/supabase/server'
import { isBudgetMonth } from '@/lib/monthly-budget'
import { loadLedgerCategory } from '@/lib/supabase/ledger-category'
import { isUuid } from '@/lib/supabase/pending-expenses'
import FinancePage from '../finance-page'
import DemoLedger from './demo-ledger'

export const metadata: Metadata = { title: '확정 원장 집계 | 개인 금융 관리' }
export const dynamic = 'force-dynamic'

type Summary = {
  purchase_count: number
  spending_minor: string
  gross_spending_minor: string
  refund_minor: string
  fee_minor: string
  categories: { id: string; name: string; amount_minor: string }[]
  accounts: { id: string; name: string; kind: 'asset' | 'liability'; change_minor: string }[]
}

async function ledgerSummary(month: string, category: string | null) {
  if (!isBudgetMonth(month)) {
    return '조회할 월을 다시 선택해 주세요.'
  }
  const supabase = await createClient()
  if (!supabase) return 'Supabase 연결이 설정되지 않았습니다.'
  const { data: session, error: authError } = await supabase.auth.getUser()
  if (authError || !session.user) return '확정 원장 집계를 보려면 인증된 사용자 세션이 필요합니다.'
  const { data, error } = await supabase.rpc('summarize_confirmed_purchases', { p_month: month + '-01' })
  if (error || !data) return '확정 원장 집계를 불러오지 못했습니다. 다시 조회해 주세요.'
  const summary = data as Summary
  const selectedCategory = summary.categories.find((item) => item.id === category)
  const transactions = selectedCategory ? await loadLedgerCategory(supabase, session.user.id, month, selectedCategory.id) : null
  return { summary, selectedCategory, transactions }
}

export default async function LedgerSummaryPage({
  searchParams,
}: { searchParams: Promise<{ month?: string | string[]; category?: string | string[]; mode?: string | string[] }> }) {
  const { month: requested, category, mode } = await searchParams
  const current = new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', timeZone: 'Asia/Seoul' }).format(new Date())
  const selected = typeof requested === 'string' ? requested : current
  const monthForm = (demo: boolean) => <form className="ledger-month" method="get">
    {demo && <input type="hidden" name="mode" value="demo" />}
    <label>조회 월<input name="month" type="month" min="1900-01" max="9998-12" defaultValue={selected} required /></label>
    <button type="submit">조회</button>
  </form>
  if (mode === 'demo' || (mode !== 'connected' && !(await createClient()))) {
    return <FinancePage demo current="ledger" title="확정 원장 집계" actions={monthForm(true)}
      description="이 브라우저에 저장된 샘플 거래 중 승인된 거래만 집계합니다.">
      <DemoLedger month={isBudgetMonth(selected) ? selected : current} category={typeof category === 'string' ? category : ''} />
    </FinancePage>
  }
  const result = await ledgerSummary(selected, isUuid(category) ? category : null)
  const summary = typeof result !== 'string' ? result.summary : null

  return (
    <FinancePage current="ledger" title="확정 원장 집계" actions={monthForm(false)}
      links={[['/transactions?tab=review', '거래 검토'], ['/account-balances', '계좌 잔액'], ['/budgets', '월별 예산']]}>
        {typeof result === 'string' || !summary ? <section className="panel" aria-label="원장 상태"><p>{typeof result === 'string' ? result : '원장 조회 결과가 없습니다.'}</p></section> : <>
          <div className="row-actions ledger-export">
            <a className="button outline" href={'/api/ledger-export?kind=transactions&month=' + selected}>확정 거래 CSV</a>
            <a className="button outline" href={'/api/ledger-export?kind=entries&month=' + selected}>분개 CSV</a>
          </div>
          {result.selectedCategory && <section className="panel budget-category-panel" aria-labelledby="category-transactions">
            <div className="section-heading"><h2 id="category-transactions">{result.selectedCategory.name} 확정 거래</h2>
              <a href={'/ledger-summary?month=' + selected}>카테고리 필터 해제</a></div>
            {result.transactions === null ? <p role="status">카테고리 거래를 불러오지 못했습니다.</p> : result.transactions.length ? <div className="table-scroll"><table>
              <thead><tr><th scope="col">거래일</th><th scope="col">거래</th><th scope="col" className="numeric">카테고리 반영 금액</th></tr></thead>
              <tbody>{result.transactions.map((item) => <tr key={item.id}>
                <td><time dateTime={item.date}>{formatSeoulTime(item.date)}</time></td>
                <th scope="row">{item.description}{item.kind === 'purchase_refund' ? ' · 환불' : item.kind === 'transfer_fee' ? ' · 이체 수수료' : item.kind === 'loan_interest' ? ' · 대출 이자' : ''}</th>
                <td className="numeric">{formatWon(item.amount)}</td>
              </tr>)}</tbody>
            </table></div> : <p>이 카테고리에 해당하는 거래가 없습니다.</p>}
          </section>}
          <section className="metric primary" aria-labelledby="ledger-purchases-title">
            <h2 id="ledger-purchases-title">월 순지출</h2>
            <strong>{formatWon(summary.spending_minor)}</strong>
            <p>구매 {formatWon(summary.gross_spending_minor)} · 환불 {formatWon(summary.refund_minor)} · 수수료·대출 이자 {formatWon(summary.fee_minor)}</p>
          </section>
          <div className="detail-grid">
            <section className="panel" aria-labelledby="ledger-categories-title">
              <h2 id="ledger-categories-title">카테고리별 확정 지출</h2>
              {summary.categories.length ? <ul className="summary-list">
                {summary.categories.map((item) => <li key={item.id}><a aria-current={item.id === result.selectedCategory?.id ? 'true' : undefined}
                  href={'/ledger-summary?' + new URLSearchParams({ month: selected, category: item.id })}>{item.name}</a><strong>{formatWon(item.amount_minor)}</strong></li>)}
              </ul> : <p className="recovery-message">이 달의 지출·환불 기록이 없습니다.</p>}
            </section>
            <section className="panel" aria-labelledby="ledger-accounts-title">
              <h2 id="ledger-accounts-title">월 계좌 변화</h2>
              <p className="recovery-message">조회 월의 확정 원장 기록에 따른 증감입니다.</p>
              {summary.accounts.length ? <ul className="summary-list">
                {summary.accounts.map((item) => <li key={item.id}><div><strong>{item.name}</strong>
                  <small>{item.kind === 'asset' ? '자산 계좌' : '카드 부채'}</small>
                </div><strong>{BigInt(item.change_minor) > 0 ? '+' : ''}{formatWon(item.change_minor)}</strong></li>)}
              </ul> : <p className="recovery-message">이 달에 변동한 계좌가 없습니다.</p>}
            </section>
          </div>
        </>}
    </FinancePage>
  )
}
