'use client'

import { useEffect, useState } from 'react'
import { goalProgress, stateLabels as goalStates, type GoalProgress } from '@/lib/goals'
import { expectedIncome, seoulDay } from '@/lib/income'
import { homeWon as won } from './editorial-home'
import { load as loadGoals } from './goals/data'
import { load as loadIncome } from './income/data'

type Flow = {
  received: bigint | null
  count: number
  expected: { total: bigint; next: { label: string; detail: string } | null } | null
  goals: { id: string; name: string; progress: GoalProgress }[] | null
  goalCount: number
}

// Home summary of this month's income (receipts and dividends, then what is still expected) and open savings goals.
export function HomeFlow({ demo, date }: { demo: boolean; date: string }) {
  const [flow, setFlow] = useState<Flow | null>(null)
  const month = date.slice(0, 7)
  const query = demo ? '?mode=demo' : ''
  useEffect(() => {
    let live = true
    Promise.allSettled([loadIncome(demo), loadGoals(demo)]).then(([income, goals]) => {
      if (!live) return
      const next: Flow = { received: null, count: 0, expected: null, goals: null, goalCount: 0 }
      if (income.status === 'fulfilled') {
        const mine = [...income.value.records, ...income.value.dividends].filter((r) => !r.reversed && seoulDay(r.received_at).startsWith(month))
        next.received = mine.reduce((sum, r) => sum + BigInt(r.amount_minor), 0n)
        next.count = mine.length
        const rows = expectedIncome(income.value.recurring, income.value.records, month, 1, date)
        next.expected = { total: rows.reduce((sum, r) => sum + r.amount, 0n), next: rows[0] ?? null }
      }
      if (goals.status === 'fulfilled') {
        const open = goals.value.goals.filter((g) => g.status === 'active')
        next.goalCount = open.length
        next.goals = open
          .map((g) => ({ id: g.id, name: g.name, target: g.target_date ?? '9999-12-31', progress: goalProgress(g, goals.value.contributions, date) }))
          .sort((a, b) => a.target.localeCompare(b.target) || a.name.localeCompare(b.name, 'ko'))
          .slice(0, 3)
      }
      setFlow(next)
    })
    return () => { live = false }
  }, [demo, date, month])

  return <section className="home-flow" aria-labelledby="home-flow-heading">
    <h2 id="home-flow-heading" className="home-flow-title">이번 달 수입과 목표</h2>
    <div className="home-flow-part">
      <div className="home-section-heading"><h3>이번 달 수입</h3><a className="home-text-link" href={'/income' + query}>수입 보기 <span aria-hidden="true">→</span></a></div>
      {!flow ? <p className="home-empty">불러오는 중입니다.</p> : flow.received === null ? <p className="home-empty">수입 기록을 불러오지 못했습니다.</p> : <>
        <p className="home-flow-value">{won(flow.received)}</p>
        <p className="home-note">입금 {flow.count}건 · 배당은 세후 금액</p>
        {flow.expected && flow.expected.total > 0n && <p className="home-flow-expected">
          남은 정기 수입 <strong>{won(flow.expected.total)}</strong>
          {flow.expected.next && <small>{flow.expected.next.label} · {flow.expected.next.detail}</small>}
        </p>}
      </>}
    </div>
    <div className="home-flow-part">
      <div className="home-section-heading"><h3>저축 목표</h3><a className="home-text-link" href={'/goals' + query}>목표 보기 <span aria-hidden="true">→</span></a></div>
      {!flow ? <p className="home-empty">불러오는 중입니다.</p> : flow.goals === null ? <p className="home-empty">목표를 불러오지 못했습니다.</p>
        : flow.goals.length === 0 ? <p className="home-empty">진행 중인 목표가 없습니다.</p> : <ul className="home-goal-list">
          {flow.goals.map(({ id, name, progress: p }) => <li key={id}>
            <div className="home-goal-row"><strong>{name}</strong><span>{p.percent.toFixed(p.percent < 10 ? 1 : 0)}%</span></div>
            <span className="home-category-track" aria-hidden="true"><span style={{ width: p.percent + '%' }} /></span>
            <small data-state={p.state}>{won(p.saved)} / {won(p.target)} · {p.required !== null && p.required > 0n ? '월 ' + won(p.required) + ' 필요' : goalStates[p.state]}</small>
          </li>)}
          {flow.goalCount > flow.goals.length && <li className="home-note">외 {flow.goalCount - flow.goals.length}개</li>}
        </ul>}
    </div>
  </section>
}
