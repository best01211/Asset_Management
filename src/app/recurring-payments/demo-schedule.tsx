'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { demoMonthlyPayments, demoRecurringHref, readDemoFinance, storageKey, today, type Finance } from '@/lib/local-finance'
import { homeWon } from '../editorial-home'
import { BudgetSummary } from '../home-summary'

export default function DemoSchedule({month, service}: {month: string; service: string}) {
  const [finance, setFinance] = useState<Finance>()
  const [error, setError] = useState(false)
  useEffect(() => {
    function refresh() {
      try {
        setFinance(readDemoFinance(localStorage))
        setError(false)
      } catch { setError(true) }
    }
    function onStorage(event: StorageEvent) {
      if (!event.key || event.key === storageKey) refresh()
    }
    const timer = window.setTimeout(refresh, 0)
    window.addEventListener('storage', onStorage)
    window.addEventListener('pageshow', refresh)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('pageshow', refresh)
    }
  }, [])
  const currentMonth = today().slice(0, 7)
  if (month !== currentMonth) return <section><h1>정기 결제</h1><p>{month} 샘플 결제 일정은 보관되어 있지 않습니다.</p><Link href={demoRecurringHref(currentMonth)}>이번 달 일정 보기</Link></section>
  if (error) return <p role="alert">브라우저의 샘플 결제 데이터를 불러오지 못했습니다.</p>
  if (!finance) return <p role="status">결제 일정을 불러오는 중입니다.</p>
  const {payments, scheduled, spent, installment, budget} = demoMonthlyPayments(finance, month)
  const item = payments.find(p => p.id === service)
  return <>
    <header className="recurring-header"><div><small>{month} · 브라우저 샘플</small><h1>정기 결제</h1></div><Link href="/demo">금융 현황으로</Link></header>
    <BudgetSummary spent={spent} installment={installment} budget={budget} scheduled={scheduled} href="/demo/budgets" />
    <div className="recurring-workspace-grid">
      <section className="panel"><h2>결제 일정</h2>
        {payments.length ? <ul className="demo-schedule-list">{payments.map(p =>
          <li key={p.id}><Link href={demoRecurringHref(month,p.id)} aria-current={p.id === service ? 'true' : undefined}>
            <span><strong>{p.name}</strong><small>{p.due} · {p.paid ? '결제 완료' : '미결제'}</small></span>
            <b>{homeWon(p.amount)}</b></Link></li>)}</ul> : <p>이번 달 정기 결제 일정이 없습니다.</p>}
      </section>
      <section className="panel" aria-label="결제 상세">
        {item ? <><h2>{item.name}</h2><p>{item.due} · {item.paid ? '결제 완료' : '미결제'}</p><p>예정 금액 <b>{homeWon(item.amount)}</b></p>
          <p>{item.paid ? '연결된 거래가 확정되어 미결제 합계에서 제외했습니다.' : '미결제 정기 결제 합계에 포함된 금액입니다.'}</p></>
          : <><h2>결제 상세</h2><p>{service ? '이 달에 해당 결제 항목이 없습니다.' : '일정에서 확인할 결제를 선택하세요.'}</p></>}
      </section>
    </div>
  </>
}
