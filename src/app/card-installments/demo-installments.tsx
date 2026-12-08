'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { billsFor, outstandingAfter, validatePlan, type InstallmentPlan } from '@/lib/card-installments'
import { formatWon } from '@/lib/format-finance'
import { readDemoFinance, storageKey, type Finance } from '@/lib/local-finance'
import MoneyInput from '../money-input'

// The installment screen on the browser sample: the same schedule and plan editor, kept in localStorage.
export default function DemoInstallments({ month, purchaseId }: { month: string; purchaseId: string | null }) {
  const router = useRouter()
  const [data, setData] = useState<Finance | null>(null)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    // Browser storage is first available after hydration.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setData(readDemoFinance(localStorage))
  }, [])
  if (!data) return <section className="panel"><p role="status">할부 계획을 불러오는 중입니다.</p></section>

  const plans = data.installmentPlans ?? []
  const cards = new Set(data.accounts.filter((a) => a.kind === 'credit').map((a) => a.id))
  const purchases = data.purchases.filter((p) => p.status === 'approved' && cards.has(p.accountId))
  const purchase = purchases.find((p) => p.id === purchaseId) ?? null
  const plan = plans.find((p) => p.purchase_id === purchaseId) ?? null
  const bills = billsFor(plans, month)
  const total = bills.reduce((sum, b) => sum + BigInt(b.principal_minor) + BigInt(b.fee_minor), 0n)
  const href = (query: Record<string, string>) => '/card-installments?' + new URLSearchParams({ mode: 'demo', month, ...query })
  const accountName = (id: string) => data.accounts.find((a) => a.id === id)?.name ?? '카드'

  async function store(next: InstallmentPlan[] | ((current: InstallmentPlan[]) => InstallmentPlan[]), done: string) {
    await navigator.locks.request(storageKey, async () => {
      const f = readDemoFinance(localStorage)
      const updated = typeof next === 'function' ? next(f.installmentPlans ?? []) : next
      localStorage.setItem(storageKey, JSON.stringify({ ...f, installmentPlans: updated }))
      setData({ ...f, installmentPlans: updated })
    })
    setMessage(done)
    router.refresh()
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!purchase) return
    const form = new FormData(event.currentTarget)
    const input = {
      first_month: String(form.get('firstMonth') ?? ''), payment_count: String(form.get('paymentCount') ?? ''),
      principal_minor: String(form.get('principal') ?? ''), fee_minor: String(form.get('fee') ?? ''),
    }
    const problem = validatePlan(input, purchase.date.slice(0, 7), BigInt(purchase.amount))
    setError(problem ?? '')
    setMessage('')
    if (problem) return
    void store((current) => [
      ...current.filter((p) => p.purchase_id !== purchase.id),
      { purchase_id: purchase.id, first_month: input.first_month, payment_count: Number(input.payment_count),
        principal_minor: input.principal_minor, fee_minor: input.fee_minor, version: (plan?.version ?? 0) + 1 },
    ], '할부 계획을 저장했습니다.')
  }

  return <div className="detail-grid">
    <section className="panel" aria-labelledby="installment-schedule">
      <h2 id="installment-schedule">{month} 예상 청구액</h2>
      <p><strong>{formatWon(String(total))}</strong> · 계획 원금과 예상 수수료 합계</p>
      <p><Link href={'/card-statements?mode=demo&month=' + month}>카드 명세서·납부 샘플 보기</Link></p>
      {bills.length === 0 ? <p>이 달의 할부 계획이 없습니다.</p> :
        <ul className="summary-list">{bills.map((bill) => {
          const p = data.purchases.find((x) => x.id === bill.purchase_id)
          return <li key={bill.purchase_id}>
            <div><Link href={href({ purchase_id: bill.purchase_id })}>{p?.merchant ?? '카드 구매'}</Link>
              <small>{p ? accountName(p.accountId) : '카드'} · {bill.payment_number}/{bill.payment_count}회차</small></div>
            <div className="numeric">
              <strong>{formatWon(bill.principal_minor)}</strong>
              {bill.fee_minor !== '0' && <small>예상 수수료 {formatWon(bill.fee_minor)}</small>}
            </div>
          </li>
        })}</ul>}
      <h3>남은 할부 원금</h3>
      <p>{formatWon(plans.reduce((sum, p) => sum + outstandingAfter(p, month), 0n).toString())} · {month} 이후 청구될 원금</p>
    </section>
    {purchase ? <section className="panel" aria-labelledby="installment-plan">
      <h2 id="installment-plan">{purchase.merchant} 할부 계획</h2>
      <p>구매일 {purchase.date} · {accountName(purchase.accountId)} · 계획 가능 원금 {formatWon(String(purchase.amount))}</p>
      <form key={purchase.id + ':' + (plan?.version ?? 0)} onSubmit={save}>
        <div className="fields">
          <label>첫 청구 월<input name="firstMonth" type="month" min={purchase.date.slice(0, 7)} max="9998-12"
            defaultValue={plan?.first_month ?? purchase.date.slice(0, 7)} required /></label>
          <label>할부 회차<input name="paymentCount" type="number" min={2} max={60} defaultValue={plan?.payment_count ?? 2} required /></label>
          <label>계획 원금 (원)<MoneyInput name="principal" defaultValue={plan?.principal_minor ?? String(purchase.amount)} required /></label>
          <label>예상 수수료 합계 (원)<MoneyInput name="fee" defaultValue={plan?.fee_minor ?? '0'} required /></label>
        </div>
        <button type="submit">할부 계획 저장</button>
      </form>
      {plan && <button className="outline" type="button"
        onClick={() => void store((current) => current.filter((p) => p.purchase_id !== purchase.id), '할부 계획을 해제했습니다.')}>할부 계획 해제</button>}
      {error && <p role="alert">{error}</p>}
      <p role="status">{message}</p>
      <p><Link href={href({})}>다른 구매 선택</Link></p>
    </section> : <section className="panel" aria-labelledby="installment-pick">
      <h2 id="installment-pick">할부 계획 등록</h2>
      {message && <p role="status">{message}</p>}
      {purchaseId && <p>할부 계획을 연결할 신용카드 구매를 찾지 못했습니다.</p>}
      <p>확정된 신용카드 구매를 고르면 할부 회차와 수수료를 정할 수 있습니다.</p>
      {purchases.length ? <ul className="summary-list">{purchases.map((p) => {
        const saved = plans.find((x) => x.purchase_id === p.id)
        return <li key={p.id}>
          <div><Link href={href({ purchase_id: p.id })}>{p.merchant}</Link>
            <small>{p.date} · {saved ? saved.first_month + '부터 ' + saved.payment_count + '회' : '일시불'}</small></div>
          <strong className="numeric">{formatWon(String(p.amount))}</strong>
        </li>
      })}</ul> : <p>확정된 신용카드 구매가 없습니다.</p>}
    </section>}
  </div>
}
