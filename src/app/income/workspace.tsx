'use client'
import Link from 'next/link'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useSearchParams } from 'next/navigation'
import { today as seoulToday } from '@/lib/local-finance'
import { won } from '@/lib/assets'
import {
  addMonths, averageIncome, dividendCategoryId, incomeBuckets, monthlyIncome, recurringStatus, seoulDay, stateLabels, validateIncome, validateRecurring,
  type IncomeInput, type IncomeRecord, type RecurringIncome, type RecurringInput, type RecurringRow,
} from '@/lib/income'
import { load, recordIncome, reverseIncome, saveRecurring, type IncomeData, type RecordTarget } from './data'
import MoneyInput from '../money-input'

const tabs = ['수입 기록', '정기 수입'] as const
type Tab = (typeof tabs)[number]
const monthText = (month: string) => month.slice(0, 4) + '년 ' + Number(month.slice(5)) + '월'
const shortMonth = (month: string) => Number(month.slice(5)) + '월'
const digits = (value: string) => value.replace(/[,\s원]/g, '')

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
      <i style={{ width: Math.max(0, Math.min(100, value)) + '%' }} />
    </span>
  )
}

function CategorySelect({ data, value, onChange }: { data: IncomeData; value: string; onChange: (value: string) => void }) {
  // Securities dividends come from the investment screen; their category is not offered here.
  const choices = data.categories.filter((c) => !c.investment_only)
  const groups = [...new Set(choices.map((c) => c.group))]
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">선택</option>
      {groups.map((g) => (
        <optgroup key={g} label={g}>
          {choices.filter((c) => c.group === g).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </optgroup>
      ))}
    </select>
  )
}

function IncomeForm({ data, demo, today, row, done }: { data: IncomeData; demo: boolean; today: string; row?: RecurringRow; done: (message: string) => void }) {
  const [input, setInput] = useState<IncomeInput>({
    category_id: row?.plan.category_id ?? '', account_id: row?.plan.account_id ?? data.accounts[0]?.id ?? '',
    amount_minor: row?.plan.amount_minor ?? '', received_on: row && row.due < today ? row.due : today, payer: row?.plan.name ?? '', memo: '',
  })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef(crypto.randomUUID())
  const set = (key: keyof IncomeInput) => (value: string) => {
    request.current = crypto.randomUUID()
    setError('')
    setInput({ ...input, [key]: key === 'amount_minor' ? digits(value) : value })
  }
  const target: RecordTarget = row ? { recurring_id: row.plan.id, recurring_month: row.due.slice(0, 7) } : null
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const problem = validateIncome(input, today)
    if (problem) return setError(problem)
    setBusy(true)
    try {
      await recordIncome(demo, input, target, request.current)
      done(won(BigInt(input.amount_minor)) + ' 수입을 기록했습니다.')
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="cs-fields as-form" onSubmit={submit}>
      {row && <p className="as-hint">{row.plan.name} · {monthText(row.due.slice(0, 7))} 입금분 ({Number(row.due.slice(8))}일 예정). 실제 입금액과 날짜로 고쳐서 기록하세요.</p>}
      <label>수입 분류<CategorySelect data={data} value={input.category_id} onChange={set('category_id')} /></label>
      <label>입금 계좌
        <select value={input.account_id} onChange={(e) => set('account_id')(e.target.value)}>
          {data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </label>
      <label>금액 (원)<MoneyInput required value={input.amount_minor} onChange={(e) => set('amount_minor')(e.target.value)} /></label>
      <label>입금일<input type="date" required max={today} value={input.received_on} onChange={(e) => set('received_on')(e.target.value)} /></label>
      <label>입금처 (선택)<input maxLength={100} value={input.payer} onChange={(e) => set('payer')(e.target.value)} placeholder="예: 회사, 거래 상대" /></label>
      <label>메모 (선택)<input maxLength={200} value={input.memo} onChange={(e) => set('memo')(e.target.value)} /></label>
      <p className="as-hint">기록한 수입은 확정 원장에 들어가 계좌 잔액과 결산에 반영됩니다. 잘못 기록했다면 수정 대신 취소한 뒤 다시 기록하세요.</p>
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={busy}>{busy ? '저장 중' : '수입 기록'}</button>
    </form>
  )
}

function ReverseForm({ income, label, demo, done }: { income: IncomeRecord; label: string; demo: boolean; done: (message: string) => void }) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef(crypto.randomUUID())
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!reason.trim()) return setError('취소 사유를 입력해 주세요.')
    setBusy(true)
    try {
      await reverseIncome(demo, income, reason, request.current)
      done(label + ' ' + won(BigInt(income.amount_minor)) + ' 수입을 취소했습니다.')
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="cs-fields as-form" onSubmit={submit}>
      <p className="as-hint as-wide">{seoulDay(income.received_at)} · {label} · {won(BigInt(income.amount_minor))}. 원래 입금일에 같은 금액을 되돌리는 기록을 남기며, 원래 기록은 지우지 않습니다.</p>
      <label className="as-wide">취소 사유<input required maxLength={200} value={reason} onChange={(e) => { request.current = crypto.randomUUID(); setError(''); setReason(e.target.value) }} placeholder="예: 금액 착오, 중복 기록" /></label>
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={busy}>{busy ? '저장 중' : '수입 취소'}</button>
    </form>
  )
}

function RecurringForm({ data, demo, today, plan, done }: { data: IncomeData; demo: boolean; today: string; plan?: RecurringIncome; done: (message: string) => void }) {
  const [input, setInput] = useState<RecurringInput>({
    name: plan?.name ?? '', category_id: plan?.category_id ?? '', account_id: plan?.account_id ?? data.accounts[0]?.id ?? '',
    amount_minor: plan?.amount_minor ?? '', day_of_month: plan ? String(plan.day_of_month) : '25', starts_on: plan?.starts_on.slice(0, 7) ?? today.slice(0, 7),
  })
  const [active, setActive] = useState(plan?.active ?? true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef(crypto.randomUUID())
  const set = (key: keyof RecurringInput) => (value: string) => {
    request.current = crypto.randomUUID()
    setError('')
    setInput({ ...input, [key]: key === 'amount_minor' ? digits(value) : value })
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const problem = validateRecurring(input)
    if (problem) return setError(problem)
    setBusy(true)
    try {
      await saveRecurring(demo, input, plan ?? null, active, request.current)
      done(input.name.trim() + (plan ? ' 정기 수입을 수정했습니다.' : ' 정기 수입을 등록했습니다.'))
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="cs-fields as-form" onSubmit={submit}>
      <label>이름<input required maxLength={100} value={input.name} onChange={(e) => set('name')(e.target.value)} placeholder="예: 월급, 용돈" /></label>
      <label>수입 분류<CategorySelect data={data} value={input.category_id} onChange={set('category_id')} /></label>
      <label>입금 계좌
        <select value={input.account_id} onChange={(e) => set('account_id')(e.target.value)}>
          {data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </label>
      <label>예상 금액 (원)<MoneyInput required value={input.amount_minor} onChange={(e) => set('amount_minor')(e.target.value)} /></label>
      <label>매월 입금일<input type="number" min={1} max={31} required value={input.day_of_month} onChange={(e) => set('day_of_month')(e.target.value)} /></label>
      {plan ? (
        <label className="gl-toggle"><input type="checkbox" checked={active} onChange={(e) => { request.current = crypto.randomUUID(); setActive(e.target.checked) }} /> 사용 중</label>
      ) : (
        <label>시작 월<input type="month" required value={input.starts_on} onChange={(e) => set('starts_on')(e.target.value)} /></label>
      )}
      <p className="as-hint as-wide">정기 수입은 예정만 표시하고 원장에 기록하지 않습니다. 실제로 입금되면 &lsquo;입금 기록&rsquo;으로 금액을 확인해 기록하세요. 31일처럼 없는 날은 그달 말일로 봅니다.</p>
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={busy}>{busy ? '저장 중' : plan ? '정기 수입 수정' : '정기 수입 등록'}</button>
    </form>
  )
}

export default function Income({ demo }: { demo: boolean }) {
  const params = useSearchParams()
  const today = seoulToday()
  const thisMonth = today.slice(0, 7)
  const tab: Tab = (tabs as readonly string[]).includes(params.get('tab') ?? '') ? (params.get('tab') as Tab) : '수입 기록'
  const requested = params.get('month') ?? ''
  const [month, setMonth] = useState(/^\d{4}-\d{2}$/.test(requested) && requested <= thisMonth && requested >= addMonths(thisMonth, -11) ? requested : thisMonth)
  const [data, setData] = useState<IncomeData | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [dialog, setDialog] = useState<null | { kind: 'record'; row?: RecurringRow } | { kind: 'reverse'; income: IncomeRecord } | { kind: 'recurring'; plan?: RecurringIncome }>(null)

  const navigate = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params.toString())
    for (const [key, value] of Object.entries(patch)) if (value) next.set(key, value); else next.delete(key)
    window.history.replaceState(null, '', '?' + next.toString())
  }
  const reload = useCallback(() => {
    load(demo).then((value) => { setError(''); setData(value) }, (e: Error) => setError(e.message))
  }, [demo])
  useEffect(() => { reload() }, [reload])

  // Ledger receipts plus the investment book's dividends: one income total, each managed where it was recorded.
  const all = data ? [...data.records, ...data.dividends].sort((a, b) => b.received_at.localeCompare(a.received_at) || b.id.localeCompare(a.id)) : []
  const categories = data ? [...data.categories, { id: dividendCategoryId, name: '증권 배당', group: '금융·투자 수익' }] : []
  const months = monthlyIncome(all, thisMonth, 12)
  const current = months.at(-1)
  const previous = months.at(-2)
  const average = data ? averageIncome(all, today) : { average: null, months: [] }
  const status = data ? recurringStatus(data.recurring, data.records, thisMonth, today) : []
  const waiting = status.filter((r) => r.state !== 'received')
  const peak = months.reduce((n, m) => (m.amount > n ? m.amount : n), 1n)
  const shown = all.filter((r) => seoulDay(r.received_at).startsWith(month))
  const buckets = incomeBuckets(all, categories, month)
  const monthTotal = months.find((m) => m.month === month)?.amount ?? 0n
  const categoryName = (id: string) => categories.find((c) => c.id === id)?.name ?? '수입'
  const accountName = (id: string) => data?.accounts.find((a) => a.id === id)?.name ?? '계좌'
  const label = (r: IncomeRecord) => r.payer || categoryName(r.category_id)
  const ready = !!data && data.accounts.length > 0 && data.categories.length > 0

  function choose(next: string) {
    setMonth(next)
    navigate({ month: next === thisMonth ? '' : next })
  }
  function done(message: string) {
    setDialog(null)
    setNotice(message)
    reload()
  }

  return (
    <div className="iv-page cs-page as-page in-page">
      <header className="iv-header">
        <div>
          <small>{demo ? '브라우저 샘플' : '확정 원장'} · {today} 기준</small>
          <h1>수입</h1>
        </div>
        <div className="iv-tools">
          <Link className="button outline" href={'/transactions?type=income' + (demo ? '&mode=demo' : '')}>거래 내역</Link>
          <button className="outline" onClick={() => setDialog({ kind: 'recurring' })} disabled={!ready}>정기 수입 등록</button>
          <button onClick={() => setDialog({ kind: 'record' })} disabled={!ready}>수입 기록</button>
        </div>
      </header>
      {error && <p role="alert">{error} <button onClick={reload}>다시 조회</button></p>}
      {notice && <p role="status" className="iv-notice">{notice}</p>}
      {!data ? (!error && <p role="status">수입을 불러오는 중입니다.</p>) : (
        <>
          {!ready && <p className="as-hint">{!data.accounts.length ? '수입을 받을 원화 예금 계좌를 먼저 등록하세요.' : '설정에서 수입 분류를 먼저 만드세요.'}</p>}
          <section className="iv-summary">
            <div>
              <span>이번 달 수입</span>
              <strong>{won(current?.amount ?? 0n)}</strong>
              <small>{monthText(thisMonth)} · {current?.count ?? 0}건</small>
            </div>
            <div>
              <span>남은 정기 수입</span>
              <b>{won(waiting.reduce((sum, r) => sum + BigInt(r.plan.amount_minor), 0n))}</b>
              <small>{waiting.length ? waiting.length + '건 입금 전' + (waiting.some((r) => r.state === 'overdue') ? ' · 확인 필요 ' + waiting.filter((r) => r.state === 'overdue').length + '건' : '') : status.length ? '이번 달 모두 입금' : '등록된 정기 수입 없음'}</small>
            </div>
            <div>
              <span>최근 3개월 평균</span>
              <b>{average.average === null ? '기록 부족' : won(average.average)}</b>
              <small>{average.average === null ? '지난달까지의 수입 기록이 없습니다' : average.months.map(shortMonth).join('·') + ' 평균'}</small>
            </div>
            <div>
              <span>지난달 수입</span>
              <b>{won(previous?.amount ?? 0n)}</b>
              <small>{previous ? monthText(previous.month) + ' · ' + previous.count + '건' : ''}</small>
            </div>
          </section>
          <nav className="iv-tabs" aria-label="수입 메뉴">
            {tabs.map((t) => <button key={t} aria-pressed={tab === t} onClick={() => navigate({ tab: t === '수입 기록' ? '' : t })}>{t}</button>)}
          </nav>

          {tab === '수입 기록' && (
            <div className="cs-grid">
              <section className="iv-panel">
                <div className="in-month">
                  <button className="outline" aria-label="이전 달" disabled={month <= addMonths(thisMonth, -11)} onClick={() => choose(addMonths(month, -1))}>‹</button>
                  <h2>{monthText(month)} 수입 <small>{won(monthTotal)}</small></h2>
                  <button className="outline" aria-label="다음 달" disabled={month >= thisMonth} onClick={() => choose(addMonths(month, 1))}>›</button>
                </div>
                {shown.length ? (
                  <div className="cs-scroll">
                    <table aria-label={monthText(month) + ' 수입 기록'}>
                      <thead><tr><th>입금일</th><th>내용</th><th>계좌</th><th className="numeric">금액</th><th><span className="sr-only">관리</span></th></tr></thead>
                      <tbody>
                        {shown.map((r) => (
                          <tr key={r.id} className={r.reversed ? 'in-reversed' : undefined}>
                            <td>{seoulDay(r.received_at).slice(5).replace('-', '.')}</td>
                            <td>
                              <b>{label(r)}</b>
                              <small>{categoryName(r.category_id)}{r.recurring_id ? ' · 정기 수입' : ''}{r.memo ? ' · ' + r.memo : ''}{r.investment ? ' · 세후' : ''}{r.reversed ? ' · 취소됨: ' + r.reversal_reason : ''}</small>
                            </td>
                            <td>{r.investment?.account ?? accountName(r.account_id)}</td>
                            <td className="numeric"><span className="in-amount">+{won(BigInt(r.amount_minor))}</span></td>
                            <td>{r.investment
                              ? <Link className="as-link" href={'/investments' + (demo ? '?mode=demo' : '')}>투자에서 관리</Link>
                              : !r.reversed && <button className="outline" onClick={() => setDialog({ kind: 'reverse', income: r })}>취소</button>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : <p>{monthText(month)}에 기록한 수입이 없습니다.</p>}
                <small>취소한 수입은 원래 입금일에 되돌리는 기록이 남고 합계에서 빠집니다. 증권 배당은 투자 화면의 기록을 세후 원화로 합산하며, 수정·취소도 투자 화면에서 합니다.</small>
                {data.dividendError && <p className="as-hint" role="status">{data.dividendError}</p>}
              </section>
              <aside className="iv-panel">
                <h2>최근 12개월</h2>
                <ul className="gl-months" aria-label="최근 12개월 수입">
                  {months.map((m) => (
                    <li key={m.month} aria-current={m.month === month ? 'true' : undefined}>
                      <span><button className="as-link" onClick={() => choose(m.month)}>{shortMonth(m.month)}</button>{m.month === thisMonth && <small> 진행 중</small>}</span>
                      <Bar value={Number(m.amount * 100n / peak)} label={monthText(m.month) + ' 수입'} />
                      <b>{won(m.amount)}</b>
                    </li>
                  ))}
                </ul>
                <h3>{shortMonth(month)} 분류별</h3>
                {buckets.length ? (
                  <ul className="summary-list">
                    {buckets.map((b) => (
                      <li key={b.id}><div><strong>{b.name}</strong><small>{b.count}건</small></div><strong>{won(BigInt(b.amount_minor))}</strong></li>
                    ))}
                  </ul>
                ) : <p>기록이 없습니다.</p>}
                <p className="as-links">
                  <Link href={'/goals?tab=' + encodeURIComponent('저축 계획') + (demo ? '&mode=demo' : '')}>저축 계획</Link>
                  <Link href={demo ? '/monthly-reports?mode=demo' : '/monthly-reports'}>결산·보고서</Link>
                </p>
              </aside>
            </div>
          )}

          {tab === '정기 수입' && (
            <div className="cs-grid">
              <section className="iv-panel">
                <h2>{monthText(thisMonth)} 입금 확인</h2>
                {status.length ? (
                  <ul className="summary-list" aria-label="이번 달 정기 수입">
                    {status.map((r) => (
                      <li key={r.plan.id} className={'in-' + r.state}>
                        <div>
                          <strong>{r.plan.name}</strong>
                          <small>{Number(r.due.slice(8))}일 · {accountName(r.plan.account_id)} · {stateLabels[r.state]}{r.record ? ' ' + seoulDay(r.record.received_at).slice(5).replace('-', '.') : ''}</small>
                        </div>
                        <div className="numeric">
                          <strong>{won(BigInt(r.record?.amount_minor ?? r.plan.amount_minor))}</strong>
                          {r.record ? r.record.amount_minor !== r.plan.amount_minor && <small>예상 {won(BigInt(r.plan.amount_minor))}</small>
                            : <button className="outline" onClick={() => setDialog({ kind: 'record', row: r })}>입금 기록</button>}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : <p>이번 달에 예정된 정기 수입이 없습니다. 월급처럼 매달 들어오는 돈을 등록하면 입금 여부와 앞으로의 현금흐름을 함께 볼 수 있습니다.</p>}
                <p className="as-links">
                  <Link href={'/assets?tab=' + encodeURIComponent('미래 현금흐름') + (demo ? '&mode=demo' : '')}>미래 현금흐름</Link>
                </p>
              </section>
              <aside className="iv-panel">
                <h2>등록한 정기 수입</h2>
                {data.recurring.length ? (
                  <ul className="summary-list">
                    {data.recurring.map((p) => (
                      <li key={p.id} className={p.active ? undefined : 'in-reversed'}>
                        <div><strong>{p.name}</strong><small>매월 {p.day_of_month}일 · {categoryName(p.category_id)} · {p.active ? monthText(p.starts_on.slice(0, 7)) + '부터' : '사용 안 함'}</small></div>
                        <div className="numeric">
                          <strong>{won(BigInt(p.amount_minor))}</strong>
                          <button className="outline" onClick={() => setDialog({ kind: 'recurring', plan: p })}>수정</button>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : <p>아직 없습니다.</p>}
                <button className="outline" onClick={() => setDialog({ kind: 'recurring' })} disabled={!ready}>정기 수입 등록</button>
              </aside>
            </div>
          )}
        </>
      )}
      {dialog?.kind === 'record' && data && (
        <Modal title={dialog.row ? dialog.row.plan.name + ' 입금 기록' : '수입 기록'} close={() => setDialog(null)}>
          <IncomeForm data={data} demo={demo} today={today} row={dialog.row} done={done} />
        </Modal>
      )}
      {dialog?.kind === 'reverse' && <Modal title="수입 취소" close={() => setDialog(null)}><ReverseForm income={dialog.income} label={label(dialog.income)} demo={demo} done={done} /></Modal>}
      {dialog?.kind === 'recurring' && data && (
        <Modal title={dialog.plan ? dialog.plan.name + ' 수정' : '정기 수입 등록'} close={() => setDialog(null)}>
          <RecurringForm data={data} demo={demo} today={today} plan={dialog.plan} done={done} />
        </Modal>
      )}
    </div>
  )
}
