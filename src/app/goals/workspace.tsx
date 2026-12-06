'use client'
import Link from 'next/link'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useSearchParams } from 'next/navigation'
import { today as seoulToday } from '@/lib/local-finance'
import { won } from '@/lib/assets'
import {
  allocations, goalProgress, monthlyContributions, savingsPlan, stateLabels, statusLabels, validateGoal,
  type Goal, type GoalInput, type GoalStatus,
} from '@/lib/goals'
import { averageIncome } from '@/lib/income'
import { createGoal, load, recordContribution, saveIncome, updateGoal, type GoalData } from './data'

const tabs = ['목표', '저축 계획'] as const
type Tab = (typeof tabs)[number]
const monthText = (month: string) => month.slice(0, 4) + '년 ' + Number(month.slice(5)) + '월'
const shortMonth = (month: string) => Number(month.slice(5)) + '월'
const digits = (value: string) => value.replace(/[,\s원]/g, '')
const signed = (n: bigint) => (n > 0n ? '+' : '') + won(n)

function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current
    el?.showModal()
    return () => el?.close()
  }, [])
  return (
    <dialog ref={ref} className="iv-dialog cs-dialog as-dialog" aria-label={title} onCancel={close}>
      <header>
        <h2>{title}</h2>
        <button className="outline" onClick={close}>닫기</button>
      </header>
      {children}
    </dialog>
  )
}

function Bar({ value, label, warn }: { value: number; label: string; warn?: boolean }) {
  return (
    <span className={'as-bar' + (warn ? ' gl-warn' : '')} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}>
      <i style={{ width: Math.max(0, Math.min(100, value)) + '%' }} />
    </span>
  )
}

function GoalForm({ data, demo, today, goal, done }: { data: GoalData; demo: boolean; today: string; goal?: Goal; done: (message: string) => void }) {
  const [input, setInput] = useState<GoalInput>({
    name: goal?.name ?? '', target_minor: goal?.target_minor ?? '', target_date: goal?.target_date ?? '',
    account_id: goal?.account_id ?? data.accounts[0]?.id ?? '', initial_minor: '',
  })
  const [status, setStatus] = useState<GoalStatus>(goal?.status ?? 'active')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef(crypto.randomUUID())
  const set = (key: keyof GoalInput) => (e: { target: { value: string } }) => {
    request.current = crypto.randomUUID()
    setError('')
    setInput({ ...input, [key]: key.endsWith('_minor') ? digits(e.target.value) : e.target.value })
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const problem = validateGoal(input, today, !!goal)
    if (problem) return setError(problem)
    setBusy(true)
    try {
      if (goal) await updateGoal(demo, goal, input, status)
      else await createGoal(demo, input, request.current)
      done(input.name.trim() + (goal ? ' 목표를 수정했습니다.' : ' 목표를 만들었습니다.'))
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="cs-fields as-form" onSubmit={submit}>
      <label>목표 이름<input required maxLength={100} value={input.name} onChange={set('name')} placeholder="예: 비상금, 여행" /></label>
      <label>목표 금액 (원)<input inputMode="numeric" required value={input.target_minor} onChange={set('target_minor')} /></label>
      <label>목표일 (선택)<input type="date" min={goal ? undefined : today} value={input.target_date} onChange={set('target_date')} /></label>
      <label>저축 계좌
        <select value={input.account_id} onChange={set('account_id')} disabled={!!goal}>
          {data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </label>
      {goal ? (
        <label className="as-wide">상태
          <select value={status} onChange={(e) => setStatus(e.target.value as GoalStatus)}>
            {(Object.keys(statusLabels) as GoalStatus[]).map((s) => <option key={s} value={s}>{statusLabels[s]}</option>)}
          </select>
        </label>
      ) : (
        <label className="as-wide">이미 모은 금액 (원, 선택)<input inputMode="numeric" value={input.initial_minor} onChange={set('initial_minor')} placeholder="0" /></label>
      )}
      <p className="as-hint">목표는 계좌의 돈을 용도별로 나눠 표시할 뿐 실제로 옮기지 않습니다. 다른 계좌로 옮겼다면 계좌 이체를 따로 기록하세요.
        {goal && ' 종료한 목표는 저축 기록을 받지 않고 계좌 배정액에서도 빠집니다.'}</p>
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={busy}>{busy ? '저장 중' : goal ? '목표 수정' : '목표 만들기'}</button>
    </form>
  )
}

function ContributionForm({ goal, accounts, demo, today, suggested, done }: {
  goal: Goal; accounts: GoalData['accounts']; demo: boolean; today: string; suggested: bigint | null; done: (message: string) => void
}) {
  // The money really moves between the goal's account and another account; '' records the earmark only.
  const others = accounts.filter((a) => a.id !== goal.account_id)
  const goalAccount = accounts.find((a) => a.id === goal.account_id)?.name ?? '목표 계좌'
  const [direction, setDirection] = useState<'in' | 'out'>('in')
  const [partner, setPartner] = useState(others[0]?.id ?? '')
  const [amount, setAmount] = useState(suggested && suggested > 0n ? suggested.toString() : '')
  const [day, setDay] = useState(today)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef(crypto.randomUUID())
  const change = <T,>(setter: (v: T) => void) => (value: T) => { request.current = crypto.randomUUID(); setError(''); setter(value) }
  const partnerName = others.find((a) => a.id === partner)?.name ?? ''
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!/^[1-9]\d{0,15}$/.test(amount)) return setError('금액을 1원 이상 입력해 주세요.')
    if (direction === 'out' && BigInt(amount) > BigInt(goal.saved_minor)) return setError('꺼내는 금액이 모은 금액보다 큽니다.')
    if (!day || day > today) return setError('날짜는 오늘까지 입력할 수 있습니다.')
    setBusy(true)
    try {
      await recordContribution(demo, { goal_id: goal.id, amount_minor: (direction === 'out' ? '-' : '') + amount, contributed_on: day, note, transfer_account_id: partner }, request.current)
      const moved = partner ? ' ' + (direction === 'in' ? partnerName + ' → ' + goalAccount : goalAccount + ' → ' + partnerName) + ' 이체도 원장에 기록했습니다.' : ''
      done(goal.name + (direction === 'in' ? '에 ' + won(BigInt(amount)) + '을 모았습니다.' : '에서 ' + won(BigInt(amount)) + '을 꺼냈습니다.') + moved)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="cs-fields as-form" onSubmit={submit}>
      <p className="as-hint">모은 금액 {won(BigInt(goal.saved_minor))} / 목표 {won(BigInt(goal.target_minor))}{suggested && suggested > 0n ? ' · 이번 달 필요 ' + won(suggested) : ''}</p>
      <fieldset className="as-wide gl-toggle">
        <legend>구분</legend>
        <label><input type="radio" name="direction" checked={direction === 'in'} onChange={() => change(setDirection)('in')} /> 모으기</label>
        <label><input type="radio" name="direction" checked={direction === 'out'} onChange={() => change(setDirection)('out')} /> 꺼내기</label>
      </fieldset>
      <label>금액 (원)<input inputMode="numeric" required value={amount} onChange={(e) => change(setAmount)(digits(e.target.value))} /></label>
      <label>날짜<input type="date" required max={today} value={day} onChange={(e) => change(setDay)(e.target.value)} /></label>
      <label className="as-wide">{direction === 'in' ? '출금 계좌' : '입금 계좌'}
        <select value={partner} onChange={(e) => change(setPartner)(e.target.value)}>
          {others.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          <option value="">이체 없이 기록만 (이미 옮긴 돈)</option>
        </select>
      </label>
      <p className="as-hint as-wide">{partner
        ? (direction === 'in' ? partnerName + '에서 ' + goalAccount : goalAccount + '에서 ' + partnerName) + '(으)로 옮기는 이체가 원장에 함께 기록됩니다.'
        : '원장에는 아무것도 기록하지 않고, ' + goalAccount + '의 돈 중 이 목표 몫만 표시합니다.'}</p>
      <label className="as-wide">메모 (선택)<input maxLength={200} value={note} onChange={(e) => change(setNote)(e.target.value)} /></label>
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={busy}>{busy ? '저장 중' : direction === 'in' ? '저축 기록' : '인출 기록'}</button>
    </form>
  )
}

function IncomeForm({ data, demo, done }: { data: GoalData; demo: boolean; done: (message: string) => void }) {
  const [value, setValue] = useState(data.settings.income?.toString() ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (value && !/^(0|[1-9]\d{0,15})$/.test(value)) return setError('월 수입을 0원 이상으로 입력해 주세요.')
    setBusy(true)
    try {
      await saveIncome(demo, value || null, data.settings.version)
      setError('')
      done(value ? '월 예상 수입을 ' + won(BigInt(value)) + '으로 저장했습니다.' : '월 예상 수입을 지웠습니다.')
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="gl-income" onSubmit={submit}>
      <label>월 예상 수입 (세후, 원)<input inputMode="numeric" value={value} onChange={(e) => setValue(digits(e.target.value))} placeholder="예: 3000000" /></label>
      <button type="submit" className="outline" disabled={busy}>{busy ? '저장 중' : '저장'}</button>
      {error && <p role="alert">{error}</p>}
    </form>
  )
}

export default function Goals({ demo }: { demo: boolean }) {
  const params = useSearchParams()
  const today = seoulToday()
  const thisMonth = today.slice(0, 7)
  const tab: Tab = (tabs as readonly string[]).includes(params.get('tab') ?? '') ? (params.get('tab') as Tab) : '목표'
  const [data, setData] = useState<GoalData | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [dialog, setDialog] = useState<null | { kind: 'goal'; goal?: Goal } | { kind: 'contribute'; goal: Goal }>(null)
  const [selected, setSelected] = useState(params.get('goal') ?? '')
  const [showClosed, setShowClosed] = useState(false)

  const navigate = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params.toString())
    for (const [key, value] of Object.entries(patch)) if (value) next.set(key, value); else next.delete(key)
    window.history.replaceState(null, '', '?' + next.toString())
  }
  const reload = useCallback(() => {
    load(demo).then((value) => { setError(''); setData(value) }, (e: Error) => setError(e.message))
  }, [demo])
  useEffect(() => { reload() }, [reload])

  const progress = new Map((data?.goals ?? []).map((g) => [g.id, goalProgress(g, data!.contributions, today)]))
  const open = (data?.goals ?? []).filter((g) => g.status !== 'closed')
  // Recorded income wins over the entered estimate as soon as a month with receipts has finished.
  const actual = data ? averageIncome(data.incomes, today) : { average: null, months: [] }
  const plan = data ? savingsPlan(actual.average ?? data.settings.income, data.spending, data.loanPrincipal, open.map((g) => progress.get(g.id)!), today) : null
  const accounts = data ? allocations(data.accounts, data.goals) : []
  const history = data ? monthlyContributions(data.contributions, today, 6) : []
  const goal = data?.goals.find((g) => g.id === selected) ?? open[0] ?? data?.goals[0] ?? null

  const saved = open.reduce((sum, g) => sum + BigInt(g.saved_minor), 0n)
  const target = open.reduce((sum, g) => sum + BigInt(g.target_minor), 0n)
  const thisMonthSaved = history.at(-1)?.amount ?? 0n
  const historyPeak = history.reduce((n, m) => (m.amount > n ? m.amount : n), 1n)
  const spendingPeak = (data?.spending ?? []).slice(-6).reduce((n, m) => (BigInt(m.amount_minor) > n ? BigInt(m.amount_minor) : n), 1n)
  const accountName = (id: string) => data?.accounts.find((a) => a.id === id)?.name ?? '계좌'

  function done(message: string) {
    setDialog(null)
    setNotice(message)
    reload()
  }

  return (
    <div className="iv-page cs-page as-page gl-page">
      <header className="iv-header">
        <div>
          <small>{demo ? '브라우저 샘플' : '확정 원장'} · {today} 기준</small>
          <h1>목표·저축</h1>
        </div>
        <div className="iv-tools">
          <Link className="button outline" href={'/assets' + (demo ? '?mode=demo' : '')}>자산·부채</Link>
          <button onClick={() => setDialog({ kind: 'goal' })} disabled={!data?.accounts.length}>목표 만들기</button>
        </div>
      </header>
      {error && <p role="alert">{error} <button onClick={reload}>다시 조회</button></p>}
      {notice && <p role="status" className="iv-notice">{notice}</p>}
      {!data || !plan ? (!error && <p role="status">목표·저축을 불러오는 중입니다.</p>) : (
        <>
          <section className="iv-summary">
            <div>
              <span>모은 금액</span>
              <strong>{won(saved)}</strong>
              <small>진행 중·달성 목표 {open.length}개 · 목표 합계 {won(target)}</small>
            </div>
            <div>
              <span>이번 달 저축</span>
              <b>{signed(thisMonthSaved)}</b>
              <small>{monthText(thisMonth)} 목표별 기록 합계</small>
            </div>
            <div>
              <span>월 필요 저축액</span>
              <b>{won(plan.required)}</b>
              <small>목표일이 있는 목표를 제때 채우는 금액</small>
            </div>
            <div>
              <span>월 저축 가능액</span>
              <b>{plan.capacity === null ? '계산 불가' : won(plan.capacity)}</b>
              <small>{plan.capacity === null ? (plan.income === null ? '수입을 기록하거나 월 예상 수입을 입력하세요' : '확정 지출 기록이 없습니다') : (plan.partial ? '이번 달 지출 기준 · ' : '') + (plan.left! < 0n ? '필요액보다 ' + won(-plan.left!) + ' 부족' : '필요액을 빼고 ' + won(plan.left!) + ' 여유')}</small>
            </div>
          </section>
          <nav className="iv-tabs" aria-label="목표·저축 메뉴">
            {tabs.map((t) => <button key={t} aria-pressed={tab === t} onClick={() => navigate({ tab: t === '목표' ? '' : t })}>{t}</button>)}
          </nav>

          {tab === '목표' && (!data.goals.length ? (
            <section className="iv-panel">
              <p>아직 목표가 없습니다. 비상금, 여행, 전세 보증금처럼 모으려는 돈에 이름과 금액을 정해 보세요.</p>
              <button onClick={() => setDialog({ kind: 'goal' })} disabled={!data.accounts.length}>목표 만들기</button>
              {!data.accounts.length && <p className="as-hint">먼저 원화 예금 계좌를 등록해야 합니다.</p>}
            </section>
          ) : (
            <div className="cs-grid">
              <section className="iv-panel">
                <h2>저축 목표</h2>
                <ul className="as-loans" aria-label="저축 목표 목록">
                  {data.goals.filter((g) => showClosed || g.status !== 'closed').map((g) => {
                    const p = progress.get(g.id)!
                    return (
                      <li key={g.id} aria-current={goal?.id === g.id ? 'true' : undefined} className={'gl-' + p.state}>
                        <button className="as-loan" onClick={() => { setSelected(g.id); navigate({ goal: g.id }) }}>
                          <span><b>{g.name}</b><small>{accountName(g.account_id)} · {g.target_date ? g.target_date + '까지' : '목표일 없음'} · {stateLabels[p.state]}</small></span>
                          <strong>{won(p.saved)}</strong>
                        </button>
                        <Bar value={p.percent} label={g.name + ' 달성률'} warn={p.state === 'behind'} />
                        <small>
                          목표 {won(p.target)} 중 {p.percent}%
                          {p.remaining > 0n && ' · 남은 금액 ' + won(p.remaining)}
                          {p.required !== null && p.required > 0n && ' · 월 ' + won(p.required) + ' 필요'}
                          {p.projected && p.remaining > 0n && ' · 현재 속도면 ' + monthText(p.projected)}
                        </small>
                        <div className="as-actions">
                          <button className="outline" onClick={() => setDialog({ kind: 'contribute', goal: g })} disabled={g.status !== 'active'}>저축 기록</button>
                          <button className="outline" onClick={() => setDialog({ kind: 'goal', goal: g })}>수정</button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
                {data.goals.some((g) => g.status === 'closed') && (
                  <button className="as-link" onClick={() => setShowClosed(!showClosed)}>{showClosed ? '종료한 목표 숨기기' : '종료한 목표 보기 (' + data.goals.filter((g) => g.status === 'closed').length + ')'}</button>
                )}
                <h3>계좌별 배정</h3>
                <div className="cs-scroll">
                  <table aria-label="계좌별 목표 배정">
                    <thead><tr><th>계좌</th><th className="numeric">잔액</th><th className="numeric">목표 배정</th><th className="numeric">자유 자금</th></tr></thead>
                    <tbody>
                      {accounts.filter((a) => a.allocated > 0n || data.goals.some((g) => g.account_id === a.id)).map((a) => (
                        <tr key={a.id}>
                          <td>{a.name}</td>
                          <td className="numeric">{a.balance === null ? '시작 잔액 필요' : won(a.balance)}</td>
                          <td className="numeric">{won(a.allocated)}</td>
                          <td className={'numeric' + (a.free !== null && a.free < 0n ? ' gl-negative' : '')}>{a.free === null ? '−' : won(a.free)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {accounts.some((a) => a.free !== null && a.free < 0n) && <p className="as-hint">목표에 배정한 금액이 계좌 잔액보다 많습니다. 목표에서 꺼내기를 기록하거나 계좌 잔액을 확인하세요.</p>}
              </section>
              {goal && (() => {
                const p = progress.get(goal.id)!
                const months = monthlyContributions(data.contributions, today, 6, goal.id)
                const peak = months.reduce((n, m) => (m.amount > n ? m.amount : n), p.required && p.required > 0n ? p.required : 1n)
                const records = data.contributions.filter((c) => c.goal_id === goal.id).slice().reverse()
                return (
                  <aside className="iv-panel">
                    <h2>{goal.name}</h2>
                    <dl className="as-facts">
                      <div><dt>모은 금액</dt><dd>{won(p.saved)} / {won(p.target)}</dd></div>
                      <div><dt>상태</dt><dd>{statusLabels[goal.status]} · {stateLabels[p.state]}</dd></div>
                      <div><dt>목표일</dt><dd>{goal.target_date ?? '없음'}{p.months !== null && p.remaining > 0n && ' · ' + p.months + '개월 남음'}</dd></div>
                      <div><dt>월 필요액</dt><dd>{p.required === null ? '목표일을 정하면 계산' : won(p.required)}</dd></div>
                      <div><dt>최근 3개월 평균</dt><dd>{p.pace === null ? '저축 없음' : won(p.pace)}</dd></div>
                      <div><dt>예상 달성</dt><dd>{p.remaining === 0n ? '달성' : p.projected ? monthText(p.projected) : '예상 불가'}</dd></div>
                    </dl>
                    <h3>월별 저축</h3>
                    <ul className="gl-months" aria-label={goal.name + ' 월별 저축'}>
                      {months.map((m) => (
                        <li key={m.month}>
                          <span>{shortMonth(m.month)}</span>
                          <Bar value={m.amount > 0n ? Number(m.amount * 100n / peak) : 0} label={monthText(m.month) + ' 저축'} warn={p.required !== null && m.amount < p.required && m.month === thisMonth} />
                          <b>{signed(m.amount)}</b>
                        </li>
                      ))}
                    </ul>
                    {p.required !== null && p.required > 0n && <small>막대 끝은 월 필요액 {won(p.required)}과 최근 최고액 중 큰 값입니다.</small>}
                    <h3>기록</h3>
                    {records.length ? (
                      <ul className="summary-list">
                        {records.map((c) => (
                          <li key={c.id}>
                            <div><strong>{c.contributed_on}</strong><small>{[c.note || (BigInt(c.amount_minor) > 0n ? '저축' : '인출'),
                              c.transfer_account_id && (BigInt(c.amount_minor) > 0n ? accountName(c.transfer_account_id) + '에서 이체' : accountName(c.transfer_account_id) + '(으)로 이체')].filter(Boolean).join(' · ')}</small></div>
                            <strong className={BigInt(c.amount_minor) < 0n ? 'gl-negative' : undefined}>{signed(BigInt(c.amount_minor))}</strong>
                          </li>
                        ))}
                      </ul>
                    ) : <p>아직 기록이 없습니다.</p>}
                  </aside>
                )
              })()}
            </div>
          ))}

          {tab === '저축 계획' && (
            <div className="cs-grid">
              <section className="iv-panel">
                <h2>월 저축 계획</h2>
                {actual.average === null ? <IncomeForm key={data.settings.version} data={data} demo={demo} done={done} /> : (
                  <p className="as-hint">수입 기록 {actual.months.map(shortMonth).join('·')} 평균을 씁니다. 직접 입력한 월 예상 수입{data.settings.income === null ? '' : '(' + won(data.settings.income) + ')'}은 수입 기록이 없을 때만 씁니다.</p>
                )}
                <div className="cs-scroll">
                  <table aria-label="월 저축 계획">
                    <tbody>
                      <tr>
                        <th>{actual.average === null ? '월 예상 수입' : '월 평균 수입'}<small>{actual.average === null ? '직접 입력 · 지난달까지의 수입 기록이 없을 때' : actual.months.map(shortMonth).join('·') + ' 수입 기록 평균'}</small></th>
                        <td className="numeric">{plan.income === null ? '입력 필요' : won(plan.income)}</td>
                      </tr>
                      <tr>
                        <th>평균 지출<small>{!plan.spendingMonths.length ? '지출 기록 없음' : plan.partial ? '이번 달 지금까지 (지난달 기록 없음)' : plan.spendingMonths.map(shortMonth).join('·') + ' 확정 원장 평균'}</small></th>
                        <td className="numeric">{plan.spending === null ? '−' : '−' + won(plan.spending)}</td>
                      </tr>
                      <tr><th>다음 달 대출 원금<small>이자는 지출에 이미 포함</small></th><td className="numeric">−{won(plan.loanPrincipal)}</td></tr>
                      <tr className="gl-subtotal"><th>월 저축 가능액</th><td className="numeric">{plan.capacity === null ? '계산 불가' : won(plan.capacity)}</td></tr>
                      <tr><th>목표 필요액<small>목표일이 있는 진행 중 목표</small></th><td className="numeric">−{won(plan.required)}</td></tr>
                    </tbody>
                    <tfoot>
                      <tr><th>{plan.left !== null && plan.left < 0n ? '부족' : '남는 금액'}</th><th className={'numeric' + (plan.left !== null && plan.left < 0n ? ' gl-negative' : '')}>{plan.left === null ? '−' : won(plan.left < 0n ? -plan.left : plan.left)}</th></tr>
                    </tfoot>
                  </table>
                </div>
                {plan.left !== null && plan.left < 0n && <p className="as-hint">지금 계획으로는 목표일을 모두 지키기 어렵습니다. 목표일을 늦추거나 목표 금액, 예산을 조정해 보세요.</p>}
                <small>평균 지출에는 카드 결제, 정기 결제, 수수료, 대출 이자가 이미 들어 있습니다. 수입은 지난달까지 기록한 수입의 최근 3개월 평균이고, 기록이 없으면 직접 입력한 값을 씁니다.</small>
                <p className="as-links">
                  <Link href={'/income' + (demo ? '?mode=demo' : '')}>수입</Link>
                  <Link href={demo ? '/demo/budgets' : '/budgets'}>월별 예산</Link>
                  <Link href={'/assets?tab=' + encodeURIComponent('미래 현금흐름') + (demo ? '&mode=demo' : '')}>미래 현금흐름</Link>
                </p>
              </section>
              <aside className="iv-panel">
                <h2>최근 6개월</h2>
                <h3>목표 저축 기록</h3>
                <ul className="gl-months" aria-label="최근 6개월 목표 저축">
                  {history.map((m) => (
                    <li key={m.month}><span>{shortMonth(m.month)}</span><Bar value={m.amount > 0n ? Number(m.amount * 100n / historyPeak) : 0} label={monthText(m.month) + ' 저축'} /><b>{signed(m.amount)}</b></li>
                  ))}
                </ul>
                <h3>확정 지출</h3>
                <ul className="gl-months" aria-label="최근 6개월 확정 지출">
                  {data.spending.slice(-6).map((m) => (
                    <li key={m.month}><span>{shortMonth(m.month)}{m.month === thisMonth && <small> 진행 중</small>}</span><Bar value={Number(BigInt(m.amount_minor) * 100n / spendingPeak)} label={monthText(m.month) + ' 지출'} /><b>{won(BigInt(m.amount_minor))}</b></li>
                  ))}
                </ul>
              </aside>
            </div>
          )}
        </>
      )}
      {dialog?.kind === 'goal' && data && <Modal title={dialog.goal ? dialog.goal.name + ' 수정' : '목표 만들기'} close={() => setDialog(null)}><GoalForm data={data} demo={demo} today={today} goal={dialog.goal} done={done} /></Modal>}
      {dialog?.kind === 'contribute' && data && (
        <Modal title={dialog.goal.name + ' 저축 기록'} close={() => setDialog(null)}>
          <ContributionForm goal={dialog.goal} accounts={data.accounts} demo={demo} today={today} suggested={progress.get(dialog.goal.id)?.required ?? null} done={done} />
        </Modal>
      )}
    </div>
  )
}
