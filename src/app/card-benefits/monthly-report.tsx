'use client'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { lastDay, monthOffset, rate, won, type BenefitTerms, type BenefitWorkspace } from '@/lib/card-benefits'
import { buildReport, draftTerms, type CardBenefitReport, type ReportPick, type ReportWorkspace } from '@/lib/card-catalog'
import Modal from './modal'
import { loadReports, refreshCatalog, saveCandidate, saveReport } from './report-data'
import { TermsEditor } from './terms-editor'

const monthText = (m: string) => m.slice(0, 4) + '년 ' + Number(m.slice(5)) + '월'
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(5) : null)
const signed = (v: string) => (BigInt(v) > 0n ? '+' : '') + won(v)
const pct = (bps: number) => (bps / 100).toLocaleString('ko-KR', { maximumFractionDigits: 1 }) + '%'

// Monthly card benefit report (card benefits screen, 월간 보고서 tab). A finished month's report is saved the first
// time it is opened from the 1st of the next month; the current month is a preview that is never saved.
export default function MonthlyReport({ demo, data, date, reportMonth, tabs, onMonth, notify }: {
  demo: boolean
  data: BenefitWorkspace
  date: string
  reportMonth: string | null
  tabs: ReactNode
  onMonth: (month: string) => void
  notify: (message: string) => void
}) {
  const current = date.slice(0, 7)
  const finished = monthOffset(current, -1)
  const [rw, setRw] = useState<ReportWorkspace>()
  const [error, fail] = useState('')
  const [refresh, bump] = useState(0)
  const [progress, setProgress] = useState<string | null>(null)
  const [live, setLive] = useState(false)
  const [picked, pick] = useState<number | null>(null)
  const [editing, edit] = useState<ReportPick | null>(null)
  const saving = useRef(new Set<string>())
  const reload = useCallback(() => bump((n) => n + 1), [])

  useEffect(() => {
    let alive = true
    loadReports(demo, date).then((v) => { if (alive) { setRw(v); fail('') } }).catch((e) => alive && fail(e.message))
    return () => { alive = false }
  }, [demo, date, refresh])

  const recorded = !!data.ledger_start && data.ledger_start <= lastDay(finished)
  const saved = rw?.reports.find((r) => r.month === finished)
  // Write last month's report the first time it is opened.
  useEffect(() => {
    if (!rw || saved || !recorded || saving.current.has(finished)) return
    saving.current.add(finished)
    saveReport(demo, buildReport(data, rw, finished, date, new Date().toISOString()))
      .then(() => reload())
      .catch((e) => fail(e.message))
  }, [rw, saved, recorded, finished, data, date, demo, reload])

  const months = useMemo(() => {
    const list = new Set([current, ...(recorded ? [finished] : []), ...(rw?.reports.map((r) => r.month) ?? [])])
    return [...list].sort().reverse()
  }, [rw, current, finished, recorded])
  const fallback = recorded && (saved || data.spending.some((s) => s.month === finished)) ? finished : current
  const month = reportMonth && months.includes(reportMonth) ? reportMonth : fallback
  const stored = rw?.reports.find((r) => r.month === month)?.report
  const report: CardBenefitReport | null = useMemo(() => {
    if (!rw) return null
    if (stored && !live) return stored
    return buildReport(data, rw, month, date, new Date().toISOString())
  }, [rw, stored, live, data, month, date])
  const index = months.indexOf(month)
  const selected = report?.picks.find((p) => p.card_id === picked) ?? report?.picks[0] ?? null
  const top = report?.picks.find((p) => BigInt(p.diff) > 0n)
  const catalogCard = (id: number) => rw?.catalog.find((c) => c.card_id === id)
  const candidate = (id: number) => rw?.candidates.find((c) => c.card_id === id)

  async function update() {
    setProgress('카드 목록을 확인하는 중')
    try {
      const names = data.categories.map((c) => c.name)
      for (let i = 0; i < 200; i++) {
        const r = await refreshCatalog(demo, names)
        if (r.remaining <= 0) break
        setProgress('카드 목록 갱신 중 · ' + r.remaining.toLocaleString('ko-KR') + '장 남음 (전체 ' + r.total.toLocaleString('ko-KR') + '장)')
      }
      notify(demo ? '샘플 카드 목록은 갱신하지 않습니다.' : '카드 목록을 갱신했습니다.')
      setLive(true)
      reload()
    } catch (e) {
      fail(e instanceof Error ? e.message : '카드 목록을 갱신하지 못했습니다.')
    } finally {
      setProgress(null)
    }
  }

  const editorData = editing && { ...data, cards: [{ id: 'catalog:' + editing.card_id, name: editing.name }] }
  const editorBase: BenefitTerms | null = editing
    ? (() => {
        const c = candidate(editing.card_id)
        if (c) return { ...c.terms, card_id: 'catalog:' + editing.card_id, version: 0 }
        const card = catalogCard(editing.card_id)
        return card ? draftTerms(card, data.categories, date) : null
      })()
    : null

  if (error && !report) return <>{tabs}<p role="alert">{error} <button onClick={reload}>다시 조회</button></p></>
  if (!report || !rw) return <>{tabs}<p role="status">월간 보고서를 불러오는 중입니다.</p></>
  const isPreview = month === current
  const yearly = top ? (BigInt(top.diff) * 12n) / 1000n * 1000n : 0n

  return (
    <>
      <section className="iv-summary cb-report-summary">
        <div>
          <span>{monthText(month)}에 받은 혜택</span>
          <strong>{won(report.received)}</strong>
          <small>카드 {report.cards.length}장 · {isPreview ? '진행 중 미리보기' : stored && !live ? day(report.created_at) + ' 생성' : '최신 기준 다시 계산'}</small>
        </div>
        <div>
          <span>더 받을 수 있는 금액</span>
          <b className={top ? 'pos' : undefined}>{top ? '월 ' + signed(top.diff) : '찾지 못함'}</b>
          <small>{top ? (top.confirmed ? '약관 확인한 카드 기준' : '1위 카드 최대치 · 1년이면 약 ' + won(yearly)) : '지금 카드보다 많이 주는 카드가 없습니다'}</small>
        </div>
        <div>
          <span>자주 쓴 카테고리</span>
          <b>{report.categories.length ? report.categories.map((c) => c.name).join(' · ') : '—'}</b>
          <small>{report.categories.length ? '지출의 ' + pct(report.categories.reduce((v, c) => v + c.share_bps, 0)) + ' · 전체 ' + won(report.spend) : '확정 지출이 없습니다'}</small>
        </div>
        <div>
          <span>비교한 카드</span>
          <b>{report.compared.toLocaleString('ko-KR')}장</b>
          <small>{demo ? '샘플 카드 목록' : report.catalog_refreshed_at ? '발급 중 · ' + day(report.catalog_refreshed_at) + ' 카드고릴라 갱신' : '카드 목록을 갱신하세요'}</small>
        </div>
      </section>
      {tabs}
      <div className="cb-report-bar">
        <div className="iv-tools">
          <button className="outline" aria-label="이전 보고서" disabled={index >= months.length - 1} onClick={() => { setLive(false); onMonth(months[index + 1]) }}>‹</button>
          <strong>{monthText(month)} {isPreview ? '미리보기' : '보고서'}</strong>
          <button className="outline" aria-label="다음 보고서" disabled={index <= 0} onClick={() => { setLive(false); onMonth(months[index - 1]) }}>›</button>
        </div>
        <small>
          {isPreview ? '이번 달은 진행 중이라 저장하지 않습니다. 매달 1일 이후 처음 열 때 지난달 보고서를 저장합니다.'
            : stored ? (live ? '최신 카드 목록과 약관으로 다시 계산했습니다. 저장된 보고서는 그대로입니다.' : '저장된 보고서입니다.') : '기록이 없는 달입니다.'}
        </small>
        <div className="iv-tools">
          {stored && <button className="outline" onClick={() => setLive(!live)}>{live ? '저장된 보고서 보기' : '최신 기준으로 다시 계산'}</button>}
          <button className="outline" onClick={update} disabled={!!progress || demo} title={demo ? '샘플 모드에서는 카드 목록을 갱신하지 않습니다' : undefined}>
            {progress ?? '카드 목록 갱신'}
          </button>
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="cs-grid cb-report-grid">
        <div className="cb-report-left">
          <section className="iv-panel">
            <h2>{monthText(month)}에 받은 혜택 <small>확정 결제 기준</small></h2>
            <table>
              <thead><tr><th>카드</th><th>결제액</th><th>받은 혜택</th><th>혜택률</th><th>놓친 혜택</th></tr></thead>
              <tbody>
                {report.cards.map((c) => (
                  <tr key={c.name}>
                    <td><strong>{c.name}</strong>{c.note && <small>{c.note}</small>}</td>
                    <td>{won(c.spend)}</td>
                    <td>{won(c.benefit)}</td>
                    <td>{BigInt(c.spend) > 0n ? pct(Number((BigInt(c.benefit) * 10000n) / BigInt(c.spend))) : '—'}</td>
                    <td>{BigInt(c.missed) > 0n ? <small>한도 초과로 {won(c.missed)} 못 받음</small> : <small>—</small>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <section className="iv-panel">
            <h2>더 받을 수 있는 카드 <span className="cb-estimate">최대치</span></h2>
            {!rw.catalog.length ? (
              <p>카드 목록이 비어 있습니다. <strong>카드 목록 갱신</strong>을 누르면 카드고릴라 공개 카드 페이지를 읽어 목록을 만듭니다. 처음 한 번은 1,500여 장을 읽어서 시간이 걸립니다.</p>
            ) : !report.picks.length ? (
              <p>{monthText(month)} 결제 기준으로 지금보다 혜택이 큰 카드를 찾지 못했습니다.</p>
            ) : (
              <table className="cb-picks-table">
                <thead><tr><th>카드 · 맞는 카테고리</th><th>예상 월 혜택</th><th>연회비(월)</th><th>순혜택</th><th>지금보다</th></tr></thead>
                <tbody>
                  {report.picks.map((p) => (
                    <tr key={p.card_id} aria-selected={p.card_id === selected?.card_id}>
                      <td>
                        <button className="cs-select" onClick={() => pick(p.card_id)}>{p.name}</button>
                        <small>{p.issuer} · {p.kind === 'check' ? '체크' : '신용'}{p.confirmed ? ' · 약관 확인함' : ''}</small>
                        <span className="cb-chips">{[...new Set(p.lines.filter((l) => BigInt(l.benefit) > 0n).map((l) => l.label.split(' · ')[0]))].slice(0, 3).map((t) => <span key={t}>{t}</span>)}</span>
                      </td>
                      <td>{won(p.benefit)}</td>
                      <td>{won(p.fee_month)}</td>
                      <td>{won(p.net)}</td>
                      <td className={BigInt(p.diff) > 0n ? 'pos' : 'neg'}>{signed(p.diff)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <small>{monthText(month)} 결제 {won(report.spend)}을 모두 그 카드 한 장으로 했을 때의 순혜택과 실제로 받은 {won(report.received)}의 차이입니다. 약관을 확인하지 않은 카드는 월 한도·전월 실적 조건을 모르는 최대치이며, 10%를 넘는 혜택은 특정 가맹점·소액 한도가 대부분이라 계산에서 뺍니다.</small>
          </section>
        </div>
        <aside className="iv-panel cb-report-detail">
          {!selected ? <p>카드를 선택하세요.</p> : (
            <>
              <h2>{selected.name} {selected.confirmed ? <span className="cb-confirmed">약관 확인함</span> : <span className="cb-estimate">최대치</span>}</h2>
              <small>{selected.issuer} · 연회비 {selected.annual_fee === null ? '정보 없음' : won(selected.annual_fee)}</small>
              <strong className={'cb-report-diff ' + (BigInt(selected.diff) > 0n ? 'pos' : 'neg')}>월 {signed(selected.diff)}</strong>
              <small>{monthText(month)} 결제를 모두 이 카드로 했다면 받았을 순혜택 {won(selected.net)} − 실제 받은 {won(report.received)}</small>
              {catalogCard(selected.card_id)?.summary && <p className="cb-summary-text">{catalogCard(selected.card_id)!.summary}</p>}
              <h3>{selected.confirmed ? '혜택 규칙별 계산' : '카테고리별 계산'}</h3>
              <dl className="iv-metrics">
                {selected.lines.map((l) => (
                  <div key={l.label}>
                    <dt>{l.label}{BigInt(l.spend) > 0n ? ' · ' + won(l.spend) : ''}{l.rate_bps ? ' × ' + rate(l.rate_bps) : ''}</dt>
                    <dd>{l.note ?? won(l.benefit)}</dd>
                  </div>
                ))}
                <div><dt>연회비 월 환산</dt><dd className="neg">−{won(selected.fee_month)}</dd></div>
              </dl>
              <p className="cb-report-note">
                {selected.confirmed
                  ? '확인한 약관으로 월 한도와 전월 실적 조건까지 계산했습니다. 카드 결제가 아닌 지출은 카테고리별 한 건으로 합쳐 계산합니다.'
                  : '카드고릴라 공개 페이지의 혜택 요약을 자동으로 정리한 값이라 실제와 다를 수 있습니다. 후보로 등록하고 상품설명서의 한도·실적 조건을 채우면 정확히 계산합니다.'}
              </p>
              <div className="iv-tools">
                {!demo && <a className="button outline" href={'https://www.card-gorilla.com/card/detail/' + selected.card_id} target="_blank" rel="noreferrer">카드고릴라에서 보기 ↗</a>}
                <button onClick={() => edit(selected)}>{selected.confirmed ? '약관 수정' : '후보로 등록 · 약관 확인'}</button>
                {selected.confirmed && (
                  <button className="outline" onClick={async () => {
                    try { await saveCandidate(demo, selected.card_id, null); notify(selected.name + ' 후보를 해제했습니다.'); setLive(true); reload() }
                    catch (e) { fail(e instanceof Error ? e.message : '후보를 해제하지 못했습니다.') }
                  }}>후보 해제</button>
                )}
              </div>
              <small>앱은 카드 발급을 권유하지 않습니다. 신청은 카드사에서 직접 하세요.</small>
            </>
          )}
        </aside>
      </div>
      {editing && editorData && editorBase && (
        <Modal title={editing.name + ' 약관 확인'} close={() => edit(null)}>
          <TermsEditor
            data={editorData}
            card={'catalog:' + editing.card_id}
            base={editorBase}
            today={date}
            intro={candidate(editing.card_id) ? '저장한 후보 약관을 고칩니다.' : '카드고릴라 요약에서 정리한 초안입니다. 상품설명서를 보고 월 한도와 전월 실적 조건을 채우세요.'}
            submitLabel="후보 약관 저장"
            onSave={async (terms) => {
              const { card_id: _card, request_id: _request, ...rest } = terms
              void _card
              void _request
              await saveCandidate(demo, editing.card_id, rest)
              edit(null)
              notify(editing.name + ' 후보 약관을 저장했습니다. 정확한 금액으로 다시 계산했습니다.')
              setLive(true)
              reload()
            }}
          />
        </Modal>
      )}
    </>
  )
}
