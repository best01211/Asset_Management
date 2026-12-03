'use client'

import { useEffect, useState } from 'react'
import { formatWon } from '@/lib/format-finance'
import { demoFinance, readDemoFinance } from '@/lib/local-finance'
import type { Finance } from '@/lib/local-finance'

const href = (month: string, category?: string) =>
  '/ledger-summary?' + new URLSearchParams({ mode: 'demo', month, ...(category ? { category } : {}) })

// Sample counterpart of summarize_confirmed_purchases: approved purchases and card payments of one month.
export function demoLedger(data: Finance, month: string) {
  const purchases = data.purchases.filter((item) => item.status === 'approved' && item.date.startsWith(month))
  const payments = (data.cardPayments ?? []).filter((item) => item.date.startsWith(month))
  const spending = purchases.reduce((sum, item) => sum + BigInt(Math.round(item.amount)), 0n)
  const categories = data.categories.map((category) => ({
    ...category,
    amount: purchases.filter((item) => item.categoryId === category.id).reduce((sum, item) => sum + BigInt(Math.round(item.amount)), 0n),
  })).filter((item) => item.amount !== 0n).sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0))
  const accounts = data.accounts.map((account) => {
    const used = purchases.filter((item) => item.accountId === account.id).reduce((sum, item) => sum + BigInt(Math.round(item.amount)), 0n)
    const paid = payments.filter((item) => item.card_id === account.id || item.bank === account.id).reduce((sum, item) => sum + BigInt(item.amount), 0n)
    // Asset accounts fall with purchases and payments; card debt rises with purchases and falls with payments.
    return { ...account, change: account.kind === 'credit' ? used - paid : -used - paid }
  }).filter((item) => item.change !== 0n)
  return { purchases, spending, categories, accounts }
}

export default function DemoLedger({ month, category }: { month: string; category: string }) {
  const [data, setData] = useState<Finance | null>(null)
  useEffect(() => {
    let loaded: Finance
    try { loaded = readDemoFinance(localStorage) } catch { loaded = demoFinance() }
    // Browser storage is first available after hydration.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setData(loaded)
  }, [])
  if (!data) return <p role="status">샘플 원장을 불러오는 중입니다.</p>
  const summary = demoLedger(data, month)
  const selected = summary.categories.find((item) => item.id === category)
  const rows = selected ? summary.purchases.filter((item) => item.categoryId === selected.id).sort((a, b) => b.date.localeCompare(a.date)) : []

  return <>
    {selected && <section className="panel budget-category-panel" aria-labelledby="category-transactions">
      <div className="section-heading"><h2 id="category-transactions">{selected.name} 확정 거래</h2>
        <a href={href(month)}>카테고리 필터 해제</a></div>
      <div className="table-scroll"><table>
        <thead><tr><th scope="col">거래일</th><th scope="col">거래</th><th scope="col" className="numeric">금액</th></tr></thead>
        <tbody>{rows.map((item) => <tr key={item.id}>
          <td><time dateTime={item.date}>{item.date}</time></td>
          <th scope="row"><a href={'/transactions?' + new URLSearchParams({ mode: 'demo', month, category: selected.id })}>{item.merchant}</a></th>
          <td className="numeric">{formatWon(String(Math.round(item.amount)))}</td>
        </tr>)}</tbody>
      </table></div>
    </section>}
    <section className="metric primary" aria-labelledby="ledger-purchases-title">
      <h2 id="ledger-purchases-title">월 순지출</h2>
      <strong>{formatWon(String(summary.spending))}</strong>
      <p>승인된 구매 {summary.purchases.length}건 · 샘플 데이터에는 환불과 이체 수수료가 없습니다.</p>
    </section>
    <div className="detail-grid">
      <section className="panel" aria-labelledby="ledger-categories-title">
        <h2 id="ledger-categories-title">카테고리별 확정 지출</h2>
        {summary.categories.length ? <ul className="summary-list">
          {summary.categories.map((item) => <li key={item.id}><a aria-current={item.id === selected?.id ? 'true' : undefined}
            href={href(month, item.id)}>{item.name}</a><strong>{formatWon(String(item.amount))}</strong></li>)}
        </ul> : <p className="recovery-message">이 달의 승인된 지출이 없습니다.</p>}
      </section>
      <section className="panel" aria-labelledby="ledger-accounts-title">
        <h2 id="ledger-accounts-title">월 계좌 변화</h2>
        <p className="recovery-message">승인된 구매와 카드 대금 납부에 따른 증감입니다. 카드 부채는 늘어난 금액을 +로 표시합니다.</p>
        {summary.accounts.length ? <ul className="summary-list">
          {summary.accounts.map((item) => <li key={item.id}><div><strong>{item.name}</strong>
            <small>{item.kind === 'asset' ? '자산 계좌' : '카드 부채'}</small>
          </div><strong>{item.change > 0n ? '+' : ''}{formatWon(String(item.change))}</strong></li>)}
        </ul> : <p className="recovery-message">이 달에 변동한 계좌가 없습니다.</p>}
      </section>
    </div>
  </>
}
