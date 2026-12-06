'use client'
import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useSearchParams } from 'next/navigation'
import { today as seoulToday } from '@/lib/local-finance'
import {
  cashFlow, loanFlows, loanSummary, methodLabels, netWorth, prepaidPrincipal, prepaymentFee, rateOn, rateUnits, seoulDay, validateLoan, won,
  type FlowItem, type Loan, type LoanInput, type LoanMethod, type RateChange,
} from '@/lib/assets'
import { forecast, load, recordPayment, registerLoan, saveConditions, type AssetData, type ConditionsInput, type PaymentInput } from './data'

const tabs = ['순자산', '대출', '미래 현금흐름'] as const
type Tab = (typeof tabs)[number]
const sourceLabels: Record<FlowItem['source'], string> = { loan: '대출 상환', installment: '카드 할부', recurring: '정기 결제', income: '정기 수입' }
const monthText = (month: string) => month.slice(0, 4) + '년 ' + Number(month.slice(5)) + '월'
const percent = (part: bigint, whole: bigint) => (whole > 0n ? Math.min(100, Number((part * 1000n) / whole) / 10) : 0)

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

function Bar({ value, label }: { value: number; label: string }) {
  return (
    <span className="as-bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}>
      <i style={{ width: value + '%' }} />
    </span>
  )
}

function LoanForm({ data, demo, today, done }: { data: AssetData; demo: boolean; today: string; done: (message: string) => void }) {
  const [input, setInput] = useState<LoanInput>({
    name: '', lender: '', original_principal_minor: '', balance_minor: '', balance_at: today, annual_rate: '',
    method: 'equal_payment', start_date: today, term_months: '36', payment_day: '25',
    repayment_account_id: data.repayAccounts[0]?.id ?? '', interest_category_id: data.categories[0]?.id ?? '',
  })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef(crypto.randomUUID())
  const set = (key: keyof LoanInput) => (e: { target: { value: string } }) => {
    request.current = crypto.randomUUID()
    setInput({ ...input, [key]: key.endsWith('_minor') ? e.target.value.replace(/[,\s]/g, '') : e.target.value })
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const problem = validateLoan(input, today)
    if (problem) return setError(problem)
    setBusy(true)
    try {
      await registerLoan(demo, input, request.current)
      done(input.name.trim() + ' 대출을 등록했습니다.')
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="cs-fields as-form" onSubmit={submit}>
      <label>대출 이름<input required maxLength={100} value={input.name} onChange={set('name')} /></label>
      <label>금융기관<input maxLength={100} value={input.lender} onChange={set('lender')} /></label>
      <label>대출 원금 (원)<input inputMode="numeric" required value={input.original_principal_minor} onChange={set('original_principal_minor')} /></label>
      <label>연 금리 (%)<input inputMode="decimal" required value={input.annual_rate} onChange={set('annual_rate')} /></label>
      <label>상환 방식
        <select value={input.method} onChange={set('method')}>
          {(Object.keys(methodLabels) as LoanMethod[]).map((m) => <option key={m} value={m}>{methodLabels[m]}</option>)}
        </select>
      </label>
      <label>대출 시작일<input type="date" required value={input.start_date} max={today} onChange={set('start_date')} /></label>
      <label>상환 기간 (개월)<input inputMode="numeric" required value={input.term_months} onChange={set('term_months')} /></label>
      <label>매월 상환일<input inputMode="numeric" required value={input.payment_day} onChange={set('payment_day')} /></label>
      <label>현재 남은 원금 (원)<input inputMode="numeric" required value={input.balance_minor} onChange={set('balance_minor')} /></label>
      <label>남은 원금 기준일<input type="date" required value={input.balance_at} max={today} onChange={set('balance_at')} /></label>
      <label>상환 계좌
        <select value={input.repayment_account_id} onChange={set('repayment_account_id')}>
          {data.repayAccounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </label>
      <label>이자 카테고리
        <select value={input.interest_category_id} onChange={set('interest_category_id')}>
          {data.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <p className="as-hint">남은 원금은 기준일의 대출 잔액으로 장부에 시작 잔액이 됩니다. 그 이후 상환만 기록하면 됩니다.</p>
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={busy}>{busy ? '저장 중' : '대출 등록'}</button>
    </form>
  )
}

function PaymentForm({ loan, data, demo, today, done }: { loan: Loan; data: AssetData; demo: boolean; today: string; done: (message: string) => void }) {
  const summary = loanSummary(loan, data.payments, today)
  const next = summary.next
  const [input, setInput] = useState<PaymentInput>({
    loan_id: loan.id, paid_on: next && next.due <= today ? next.due : today, installment: next?.number ?? null,
    from_account_id: loan.repayment_account_id, principal_minor: next ? next.principal.toString() : '', interest_minor: next ? next.interest.toString() : '0',
  })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef(crypto.randomUUID())
  const change = (patch: Partial<PaymentInput>) => {
    request.current = crypto.randomUUID()
    setInput({ ...input, ...patch })
  }
  const amount = /^(0|[1-9]\d{0,15})$/
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!amount.test(input.principal_minor) || !amount.test(input.interest_minor) || input.principal_minor === '0' && input.interest_minor === '0')
      return setError('원금 또는 이자를 1원 이상 입력해 주세요.')
    if (BigInt(input.principal_minor) > BigInt(loan.balance_minor ?? loan.opening_minor)) return setError('상환 원금이 남은 원금보다 큽니다.')
    if (input.paid_on > today || input.paid_on <= seoulDay(loan.opening_at)) return setError('상환일은 남은 원금 기준일 다음 날부터 오늘까지입니다.')
    setBusy(true)
    try {
      await recordPayment(demo, input, request.current)
      done(loan.name + ' 상환을 기록했습니다. 원금 ' + won(BigInt(input.principal_minor)) + ', 이자 ' + won(BigInt(input.interest_minor)))
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="cs-fields as-form" onSubmit={submit}>
      <p className="as-hint as-wide">
        남은 원금 {won(BigInt(loan.balance_minor ?? loan.opening_minor))}
        {next && <> · 예정 {next.number}회차 {next.due} · {won(next.total)}</>}
      </p>
      <label>상환일<input type="date" required max={today} value={input.paid_on} onChange={(e) => change({ paid_on: e.target.value })} /></label>
      <label>회차
        <input inputMode="numeric" value={input.installment ?? ''} placeholder="선택"
          onChange={(e) => change({ installment: /^[1-9]\d{0,2}$/.test(e.target.value) ? Number(e.target.value) : null })} />
      </label>
      <label>원금 (원)<input inputMode="numeric" required value={input.principal_minor} onChange={(e) => change({ principal_minor: e.target.value.replace(/[,\s]/g, '') })} /></label>
      <label>이자 (원)<input inputMode="numeric" required value={input.interest_minor} onChange={(e) => change({ interest_minor: e.target.value.replace(/[,\s]/g, '') })} /></label>
      <label className="as-wide">출금 계좌
        <select value={input.from_account_id} onChange={(e) => change({ from_account_id: e.target.value })}>
          {data.repayAccounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </label>
      {(() => {
        // Principal beyond the scheduled one is a prepayment; estimate the fee so it can be added to the interest line.
        if (!/^\d{1,16}$/.test(input.principal_minor)) return null
        const extra = prepaidPrincipal(summary.rows, input.installment, BigInt(input.principal_minor))
        const { fee, until } = prepaymentFee(loan, extra, input.paid_on)
        if (extra === 0n) return null
        return <p className="as-hint as-wide" role="status">
          예정 원금보다 {won(extra)} 더 갚는 중도 상환입니다.{' '}
          {fee > 0n ? <>예상 중도상환 수수료 {won(fee)}({until}까지 줄어듦). 은행이 수수료를 받았다면 이자 칸에 더해 기록하세요.{' '}
            <button type="button" className="as-link" onClick={() => change({ interest_minor: (BigInt(/^\d{1,16}$/.test(input.interest_minor) ? input.interest_minor : '0') + fee).toString() })}>이자에 {won(fee)} 더하기</button></>
            : until ? <>수수료 면제 기간({until} 이후)이라 중도상환 수수료가 없습니다.</> : <>대출 조건에 중도상환 수수료가 없습니다.</>}
        </p>
      })()}
      <p className="as-hint as-wide">원금은 대출 잔액을 줄이고, 이자는 {data.categories.find((c) => c.id === loan.interest_category_id)?.name ?? '이자'} 지출로 기록합니다. 은행이 알려 준 실제 금액으로 고쳐 저장하세요.</p>
      {error && <p role="alert" className="as-wide">{error}</p>}
      <button type="submit" disabled={busy}>{busy ? '저장 중' : '상환 기록'}</button>
    </form>
  )
}

function ConditionsForm({ loan, demo, done }: { loan: Loan; demo: boolean; done: (message: string) => void }) {
  const [input, setInput] = useState<ConditionsInput>({
    grace_months: String(loan.grace_months ?? 0), prepayment_fee_rate: String(Number(loan.prepayment_fee_rate ?? '0')),
    prepayment_fee_months: String(loan.prepayment_fee_months ?? 0), rate_changes: loan.rate_changes ?? [],
  })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const change = (patch: Partial<ConditionsInput>) => { setError(''); setInput({ ...input, ...patch }) }
  const setRate = (i: number, patch: Partial<RateChange>) => change({ rate_changes: input.rate_changes.map((r, j) => j === i ? { ...r, ...patch } : r) })
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const grace = Number(input.grace_months || '0'), months = Number(input.prepayment_fee_months || '0')
    const feeRate = input.prepayment_fee_rate || '0'
    if (!Number.isInteger(grace) || grace < 0 || grace >= loan.term_months) return setError('거치 기간은 0개월부터 대출 기간(' + loan.term_months + '개월)보다 짧게 입력해 주세요.')
    if (!/^\d{1,2}(\.\d{1,4})?$/.test(feeRate) || Number(feeRate) > 10) return setError('중도상환 수수료율은 0~10%로 입력해 주세요.')
    if (!Number.isInteger(months) || months < 0 || months > 600 || (Number(feeRate) === 0) !== (months === 0))
      return setError('수수료율과 부과 기간은 함께 입력하거나 함께 0으로 두세요.')
    const days = input.rate_changes.map((r) => r.effective_on)
    if (input.rate_changes.some((r) => !r.effective_on || r.effective_on <= loan.start_date || rateUnits(r.annual_rate) === null) || new Set(days).size !== days.length)
      return setError('금리 변경일은 대출 시작일(' + loan.start_date + ') 이후로, 날짜마다 하나씩 금리와 함께 입력해 주세요.')
    setBusy(true)
    try {
      await saveConditions(demo, loan, { ...input, grace_months: String(grace), prepayment_fee_months: String(months), prepayment_fee_rate: feeRate })
      done(loan.name + ' 대출 조건을 저장했습니다. 상환 일정을 다시 계산했습니다.')
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="cs-fields as-form" onSubmit={submit}>
      <label>거치 기간 (개월)<input inputMode="numeric" value={input.grace_months} onChange={(e) => change({ grace_months: e.target.value.replace(/\D/g, '') })} /></label>
      <p className="as-hint">거치 기간에는 이자만 내고, 이후 남은 기간에 원금을 나눠 갚습니다.</p>
      <label>중도상환 수수료율 (%)<input inputMode="decimal" value={input.prepayment_fee_rate} onChange={(e) => change({ prepayment_fee_rate: e.target.value.trim() })} /></label>
      <label>수수료 부과 기간 (개월)<input inputMode="numeric" value={input.prepayment_fee_months} onChange={(e) => change({ prepayment_fee_months: e.target.value.replace(/\D/g, '') })} /></label>
      <p className="as-hint">수수료 = 중도 상환 원금 × 수수료율 × 남은 부과 기간 ÷ 전체 부과 기간. 보통 대출 시작부터 36개월입니다.</p>
      <fieldset className="as-wide as-rates">
        <legend>금리 변경 (변동 금리)</legend>
        <p className="as-hint">처음 금리 연 {Number(loan.annual_rate)}% · 변경일 이후 예정일부터 새 금리로 이자와 월 상환액을 다시 계산합니다.</p>
        {input.rate_changes.map((r, i) => (
          <div key={i} className="as-rate-row">
            <label>적용일<input type="date" min={loan.start_date} value={r.effective_on} onChange={(e) => setRate(i, { effective_on: e.target.value })} /></label>
            <label>연 금리 (%)<input inputMode="decimal" value={r.annual_rate} onChange={(e) => setRate(i, { annual_rate: e.target.value.trim() })} /></label>
            <button type="button" className="outline" onClick={() => change({ rate_changes: input.rate_changes.filter((_, j) => j !== i) })}>삭제</button>
          </div>
        ))}
        <button type="button" className="outline" disabled={input.rate_changes.length >= 120}
          onClick={() => change({ rate_changes: [...input.rate_changes, { effective_on: '', annual_rate: loan.annual_rate }] })}>금리 변경 추가</button>
      </fieldset>
      {error && <p role="alert" className="as-wide">{error}</p>}
      <button type="submit" disabled={busy}>{busy ? '저장 중' : '조건 저장'}</button>
    </form>
  )
}

export default function Assets({ demo }: { demo: boolean }) {
  const params = useSearchParams()
  const today = seoulToday()
  const thisMonth = today.slice(0, 7)
  const tab: Tab = (tabs as readonly string[]).includes(params.get('tab') ?? '') ? (params.get('tab') as Tab) : '순자산'
  const [data, setData] = useState<AssetData | null>(null)
  const [flows, setFlows] = useState<{ items: FlowItem[]; foreign: number } | null>(null)
  const [error, setError] = useState('')
  const [flowError, setFlowError] = useState('')
  const [notice, setNotice] = useState('')
  const [dialog, setDialog] = useState<null | { kind: 'loan' } | { kind: 'payment'; loan: Loan } | { kind: 'conditions'; loan: Loan }>(null)
  const [selectedLoan, setSelectedLoan] = useState(params.get('loan') ?? '')
  const [selectedMonth, setSelectedMonth] = useState(thisMonth)

  const navigate = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params.toString())
    for (const [key, value] of Object.entries(patch)) if (value) next.set(key, value); else next.delete(key)
    window.history.replaceState(null, '', '?' + next.toString())
  }
  const reload = useCallback(() => {
    load(demo).then((value) => { setError(''); setData(value) }, (e: Error) => setError(e.message))
    forecast(demo, thisMonth).then((value) => { setFlowError(''); setFlows(value) }, (e: Error) => setFlowError(e.message))
  }, [demo, thisMonth])
  useEffect(() => { reload() }, [reload])

  const worth = useMemo(() => (data ? netWorth(data.accounts, data.investments) : null), [data])
  const summaries = useMemo(() => new Map((data?.loans ?? []).map((loan) => [loan.id, loanSummary(loan, data!.payments, today)])), [data, today])
  const months = useMemo(() => data && flows ? cashFlow([...loanFlows(data.loans, data.payments, today), ...flows.items], thisMonth, 12) : null, [data, flows, today, thisMonth])
  const loan = data?.loans.find((l) => l.id === selectedLoan) ?? data?.loans[0] ?? null
  const peak = months ? months.reduce((n, m) => (m.total > n ? m.total : n), 0n) : 0n

  function done(message: string) {
    setDialog(null)
    setNotice(message)
    reload()
  }

  return (
    <div className="iv-page cs-page as-page">
      <header className="iv-header">
        <div>
          <small>{demo ? '브라우저 샘플' : '확정 원장'} · {today} 기준</small>
          <h1>자산·부채</h1>
        </div>
        <div className="iv-tools">
          <Link className="button outline" href={demo ? '/demo/accounts' : '/account-balances'}>계좌 잔액</Link>
          <button onClick={() => setDialog({ kind: 'loan' })} disabled={!data?.repayAccounts.length}>대출 등록</button>
        </div>
      </header>
      {error && <p role="alert">{error} <button onClick={reload}>다시 조회</button></p>}
      {notice && <p role="status" className="iv-notice">{notice}</p>}
      {!data || !worth ? (!error && <p role="status">자산·부채를 불러오는 중입니다.</p>) : (
        <>
          <section className="iv-summary">
            <div>
              <span>순자산</span>
              <strong>{won(worth.net)}</strong>
              <small>{worth.unknown.length ? '확인된 금액만 합산 · 제외 ' + worth.unknown.length + '건' : '자산 − 부채'}</small>
            </div>
            <div>
              <span>자산</span>
              <b>{won(worth.assets)}</b>
              <small>예금·현금 {won(worth.cash)}{worth.investments !== null && ' · 투자 ' + won(worth.investments)}</small>
            </div>
            <div>
              <span>부채</span>
              <b>{won(worth.liabilities)}</b>
              <small>카드 {won(worth.cards)} · 대출 {won(worth.loans)}</small>
            </div>
            <div>
              <span>이번 달 예정 지출</span>
              <b>{months ? won(months[0].total) : flowError ? '조회 실패' : '계산 중'}</b>
              <small>{months && months[0].income > 0n ? '남은 정기 수입 ' + won(months[0].income) + ' · ' : ''}대출 상환·카드 할부·정기 결제</small>
            </div>
          </section>
          <nav className="iv-tabs" aria-label="자산·부채 메뉴">
            {tabs.map((t) => <button key={t} aria-pressed={tab === t} onClick={() => navigate({ tab: t === '순자산' ? '' : t })}>{t}</button>)}
          </nav>

          {tab === '순자산' && (
            <div className="cs-grid">
              <section className="iv-panel">
                <h2>자산과 부채 구성</h2>
                <div className="cs-scroll">
                  <table>
                    <thead><tr><th>구분</th><th>계좌</th><th className="numeric">금액</th></tr></thead>
                    <tbody>
                      {data.accounts.filter((a) => a.kind === 'asset').map((a) => (
                        <tr key={a.id}><td>예금·현금</td><td>{a.name}</td><td className="numeric">{a.balance_minor === null ? '시작 잔액 필요' : won(BigInt(a.balance_minor))}</td></tr>
                      ))}
                      <tr>
                        <td>투자</td>
                        <td><Link href={'/investments' + (demo ? '?mode=demo' : '')}>주식·ETF·외화</Link><small>{data.investmentNote}</small></td>
                        <td className="numeric">{data.investments === null ? '산정 보류' : won(data.investments)}</td>
                      </tr>
                      {data.accounts.filter((a) => a.kind === 'liability').map((a) => (
                        <tr key={a.id}>
                          <td>{a.loan ? '대출' : '카드 부채'}</td>
                          <td>{a.loan ? <button className="as-link" onClick={() => { setSelectedLoan(data.loans.find((l) => l.account_id === a.id)?.id ?? ''); navigate({ tab: '대출' }) }}>{a.name}</button> : a.name}</td>
                          <td className="numeric">{a.balance_minor === null ? '시작 잔액 필요' : '−' + won(BigInt(a.balance_minor))}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot><tr><th colSpan={2}>순자산</th><th className="numeric">{won(worth.net)}</th></tr></tfoot>
                  </table>
                </div>
                {worth.unknown.length > 0 && <small>합산에서 제외: {worth.unknown.join(', ')}. 계좌 잔액에서 시작 잔액을 기록하면 포함됩니다.</small>}
              </section>
              <aside className="iv-panel">
                <h2>자산·부채 비율</h2>
                <ul className="as-split">
                  <li><span>예금·현금</span><Bar value={percent(worth.cash, worth.assets)} label="자산 중 예금·현금 비율" /><b>{percent(worth.cash, worth.assets)}%</b></li>
                  <li><span>투자</span><Bar value={percent(worth.investments ?? 0n, worth.assets)} label="자산 중 투자 비율" /><b>{percent(worth.investments ?? 0n, worth.assets)}%</b></li>
                  <li><span>부채 비율</span><Bar value={percent(worth.liabilities, worth.assets)} label="자산 대비 부채 비율" /><b>{percent(worth.liabilities, worth.assets)}%</b></li>
                </ul>
                <h3>월말 순자산</h3>
                {data.closings.filter((c) => c.net_minor !== null).length ? (
                  <ol className="as-trend">
                    {data.closings.filter((c) => c.net_minor !== null).slice(-6).map((c) => <li key={c.month}><span>{monthText(c.month)}</span><b>{won(BigInt(c.net_minor!))}</b></li>)}
                  </ol>
                ) : (
                  <p>저장된 월말 결산이 없습니다. <Link href={'/monthly-reports' + (demo ? '?mode=demo' : '')}>결산·보고서</Link>에서 월말 결산을 확정하면 추이가 쌓입니다.</p>
                )}
              </aside>
            </div>
          )}

          {tab === '대출' && (!data.loans.length ? (
            <section className="iv-panel">
              <p>등록된 대출이 없습니다. 대출을 등록하면 상환 일정과 원금·이자를 나눠 기록할 수 있습니다.</p>
              <button onClick={() => setDialog({ kind: 'loan' })} disabled={!data.repayAccounts.length}>대출 등록</button>
            </section>
          ) : (
            <div className="cs-grid">
              <section className="iv-panel">
                <h2>대출 목록</h2>
                <ul className="as-loans" aria-label="대출 목록">
                  {data.loans.map((l) => {
                    const s = summaries.get(l.id)!
                    return (
                      <li key={l.id} aria-current={loan?.id === l.id ? 'true' : undefined}>
                        <button className="as-loan" onClick={() => { setSelectedLoan(l.id); navigate({ loan: l.id }) }}>
                          <span><b>{l.name}</b><small>{l.lender || '금융기관 미입력'} · {methodLabels[l.method]} · 연 {Number(rateOn(l, today))}%{l.rate_changes?.length ? ' 변동' : ''}</small></span>
                          <strong>{won(s.balance)}</strong>
                        </button>
                        <Bar value={s.progress} label={l.name + ' 상환 진행률'} />
                        <small>
                          원금 {won(BigInt(l.original_principal_minor))} 중 {s.progress}% 상환 ·{' '}
                          {s.next ? (s.next.overdue ? '납부 확인 필요 ' : '다음 ') + s.next.due + ' ' + won(s.next.total) : '상환 완료'}
                          {s.payoff && ' · 만기 ' + s.payoff}
                        </small>
                        <div className="as-actions">
                          <button className="outline" onClick={() => setDialog({ kind: 'payment', loan: l })} disabled={s.balance <= 0n}>상환 기록</button>
                          <button className="outline" onClick={() => setDialog({ kind: 'conditions', loan: l })}>대출 조건</button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </section>
              {loan && (() => {
                const s = summaries.get(loan.id)!
                const history = data.payments.filter((p) => p.loan_id === loan.id).slice().reverse()
                return (
                  <aside className="iv-panel">
                    <h2>{loan.name} 상환 일정</h2>
                    <dl className="as-facts">
                      <div><dt>남은 원금</dt><dd>{won(s.balance)}</dd></div>
                      <div><dt>남은 예상 이자</dt><dd>{won(s.remainingInterest)}</dd></div>
                      <div><dt>기록한 상환</dt><dd>원금 {won(s.paidPrincipal)} · 이자 {won(s.paidInterest)}</dd></div>
                      <div><dt>상환일</dt><dd>매월 {loan.payment_day}일 · {loan.term_months}개월{loan.grace_months ? ' (거치 ' + loan.grace_months + '개월)' : ''}</dd></div>
                      <div><dt>금리</dt><dd>연 {Number(rateOn(loan, today))}%{(() => {
                        const upcoming = (loan.rate_changes ?? []).filter((c) => c.effective_on > today)[0]
                        return upcoming ? ' · ' + upcoming.effective_on + '부터 ' + Number(upcoming.annual_rate) + '%' : loan.rate_changes?.length ? ' · 변동 금리' : ' · 고정'
                      })()}</dd></div>
                      <div><dt>중도상환 수수료</dt><dd>{Number(loan.prepayment_fee_rate ?? '0') > 0
                        ? Number(loan.prepayment_fee_rate) + '% · ' + prepaymentFee(loan, 1n, today).until + '까지 줄어듦'
                        : '없음'}</dd></div>
                    </dl>
                    <div className="cs-scroll as-schedule">
                      <table aria-label={loan.name + ' 남은 상환 일정'}>
                        <thead><tr><th>회차</th><th>예정일</th><th className="numeric">원금</th><th className="numeric">이자</th><th className="numeric">상환 후 잔액</th></tr></thead>
                        <tbody>
                          {s.rows.map((r) => (
                            <tr key={r.number + r.due} className={r.overdue ? 'as-overdue' : undefined}>
                              <td>{r.number}</td><td>{r.due}{r.overdue && <small>납부 확인 필요</small>}</td>
                              <td className="numeric">{won(r.principal)}</td><td className="numeric">{won(r.interest)}</td><td className="numeric">{won(r.balance)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <small>남은 원금과 대출 조건(거치 기간·금리 변경)으로 계산한 예상치입니다. 원 미만 이자는 버리며 실제 청구액은 은행 안내를 따릅니다.</small>
                    <h3>상환 기록</h3>
                    {history.length ? (
                      <ul className="summary-list">
                        {history.map((p) => (
                          <li key={p.id}>
                            <div><strong>{seoulDay(p.paid_at)}</strong><small>{p.installment ? p.installment + '회차 · ' : ''}{data.repayAccounts.find((a) => a.id === p.from_account_id)?.name ?? '출금 계좌'}</small></div>
                            <div className="numeric"><strong>{won(BigInt(p.principal_minor) + BigInt(p.interest_minor))}</strong><small>원금 {won(BigInt(p.principal_minor))} · 이자 {won(BigInt(p.interest_minor))}</small></div>
                          </li>
                        ))}
                      </ul>
                    ) : <p>{seoulDay(loan.opening_at)} 남은 원금 기록 이후 상환 기록이 없습니다.</p>}
                  </aside>
                )
              })()}
            </div>
          ))}

          {tab === '미래 현금흐름' && (
            <div className="cs-grid">
              <section className="iv-panel">
                <h2>앞으로 12개월 현금흐름</h2>
                {flowError && <p role="alert">{flowError}</p>}
                {!months ? !flowError && <p role="status">현금흐름을 계산하는 중입니다.</p> : (
                  <div className="cs-scroll">
                    <table aria-label="월별 현금흐름">
                      <thead><tr><th>월</th><th className="numeric">정기 수입</th><th className="numeric">대출 상환</th><th className="numeric">카드 할부</th><th className="numeric">정기 결제</th><th className="numeric">예정 지출</th><th className="numeric">수입 − 지출</th></tr></thead>
                      <tbody>
                        {months.map((m) => (
                          <tr key={m.month} aria-selected={m.month === selectedMonth}>
                            <td><button className="as-link" onClick={() => setSelectedMonth(m.month)}>{monthText(m.month)}</button></td>
                            <td className="numeric">{won(m.income)}</td>
                            <td className="numeric">{won(m.loan)}</td><td className="numeric">{won(m.installment)}</td><td className="numeric">{won(m.recurring)}</td>
                            <td className="numeric"><div className="as-total"><b>{won(m.total)}</b><Bar value={percent(m.total, peak)} label={monthText(m.month) + ' 예정 지출 비교'} /></div></td>
                            <td className={'numeric' + (m.net < 0n ? ' as-negative' : '')}>{(m.net > 0n ? '+' : '') + won(m.net)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <small>
                  이미 정해진 지출과 등록한 정기 수입만 더합니다. 변동 지출과 비정기 수입은 포함하지 않으며, 정기 결제와 정기 수입은 이번 달 남은 회차부터 반영합니다.
                  {flows && flows.foreign > 0 && ' 외화 정기 결제 ' + flows.foreign + '건은 환산 기준이 없어 제외했습니다.'}
                </small>
              </section>
              {months && (() => {
                const m = months.find((x) => x.month === selectedMonth) ?? months[0]
                return (
                  <aside className="iv-panel">
                    <h2>{monthText(m.month)} 상세</h2>
                    {m.items.length ? (
                      <ul className="summary-list">
                        {m.items.map((item, i) => (
                          <li key={i}><div><strong>{item.label}</strong><small>{sourceLabels[item.source]}{item.detail ? ' · ' + item.detail : ''}</small></div><strong>{(item.source === 'income' ? '+' : '') + won(item.amount)}</strong></li>
                        ))}
                      </ul>
                    ) : <p>이 달에 정해진 수입·지출이 없습니다.</p>}
                    <p className="as-links">
                      <Link href={'/income?tab=' + encodeURIComponent('정기 수입') + (demo ? '&mode=demo' : '')}>정기 수입</Link>
                      <Link href={'/recurring-payments' + (demo ? '?mode=demo' : '?month=' + m.month)}>정기 결제</Link>
                      <Link href={'/card-installments?month=' + m.month + (demo ? '&mode=demo' : '')}>카드 할부</Link>
                    </p>
                  </aside>
                )
              })()}
            </div>
          )}
        </>
      )}
      {dialog?.kind === 'loan' && data && <Modal title="대출 등록" close={() => setDialog(null)}><LoanForm data={data} demo={demo} today={today} done={done} /></Modal>}
      {dialog?.kind === 'conditions' && <Modal title={dialog.loan.name + ' 대출 조건'} close={() => setDialog(null)}><ConditionsForm loan={dialog.loan} demo={demo} done={done} /></Modal>}
      {dialog?.kind === 'payment' && data && <Modal title={dialog.loan.name + ' 상환 기록'} close={() => setDialog(null)}><PaymentForm loan={dialog.loan} data={data} demo={demo} today={today} done={done} /></Modal>}
    </div>
  )
}
