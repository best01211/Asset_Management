'use client'
import Link from 'next/link'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useSearchParams, useRouter } from 'next/navigation'
import { today } from '@/lib/local-finance'
import { isBudgetMonth } from '@/lib/monthly-budget'
import {
  available,
  kinds,
  linesTotal,
  monthOffset,
  paymentStatus,
  remaining,
  stageName,
  sum,
  verification,
  won,
  type Statement,
  type Workspace,
} from '@/lib/card-statements'
import { load, change, type Action } from './data'
import dynamic from 'next/dynamic'
const Editor = dynamic(() => import('./editor').then((m) => m.Editor), {
  ssr: false,
  loading: () => <p role="status">등록 양식을 불러오는 중입니다.</p>,
})
import { PaymentForm } from './payment-form'

function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current
    el?.showModal()
    return () => el?.close()
  }, [])
  return (
    <dialog ref={ref} className="iv-dialog cs-dialog" aria-label={title} onCancel={close}>
      <header>
        <h2>{title}</h2>
        <button className="outline" onClick={close}>
          닫기
        </button>
      </header>
      {children}
    </dialog>
  )
}
export default function Statements({ demo, detail }: { demo: boolean; detail?: string }) {
  const params = useSearchParams(),
    router = useRouter(),
    date = today()
  const month = isBudgetMonth(params.get('month')) ? params.get('month')! : date.slice(0, 7)
  const tab = params.get('tab') || '명세서 관리'
  const analysis = tab === '청구 분석'
  const lookup = params.has('month') ? undefined : detail
  const [result, set] = useState<{ month: string; data: Workspace; analysis: boolean }>(),
    [error, fail] = useState(''),
    [refresh, bump] = useState(0)
  const [dialog, open] = useState<'' | 'new' | 'edit' | 'pay' | 'alerts'>(''),
    [filter, filterBy] = useState('전체'),
    [expanded, expand] = useState(false)
  const [query, search] = useState(''),
    [sort, order] = useState('결제일'),
    [page, paginate] = useState(0)
  const data = result?.month === month ? result.data : undefined
  const href = (id = '', updates: Record<string, string> = {}) => {
    const q = new URLSearchParams(params.toString())
    q.set('month', month)
    if (demo) q.set('mode', 'demo')
    for (const [k, v] of Object.entries(updates)) q.set(k, v)
    return '/card-statements' + (id ? '/' + encodeURIComponent(id) : '') + '?' + q
  }
  const navigate = (updates: Record<string, string>) =>
    window.history.replaceState(null, '', href(detail, updates))
  const reload = useCallback(() => bump((n) => n + 1), [])
  useEffect(() => {
    let live = true
    load(demo, month, analysis, lookup)
      .then((data) => {
        if (live) {
          if (lookup && data.month !== month) {
            const url = new URL(window.location.href)
            url.searchParams.set('month', data.month)
            window.history.replaceState(null, '', url)
          }
          set({ month: data.month, data, analysis })
          fail('')
        }
      })
      .catch((e) => {
        if (live) fail(e.message)
      })
    return () => {
      live = false
    }
  }, [demo, month, refresh, analysis, lookup])
  useEffect(() => {
    if (demo) {
      window.addEventListener('storage', reload)
      return () => window.removeEventListener('storage', reload)
    }
  }, [demo, reload])
  async function save(a: Action) {
    await change(demo, a)
    open('')
    if (a.action === 'save') navigate({ selected: a.statement.id })
    reload()
  }
  const name = (id: string) => data?.accounts.find((a) => a.id === id)?.name || '미지정'
  const rows = (data?.rows || []).slice().sort((a, b) => a.due.localeCompare(b.due))
  const selected =
    rows.find((r) => r.id === (detail || params.get('selected'))) ||
    (!detail ? rows.find((s) => s.stage === 'confirmed' && remaining(s) > 0n) || rows[0] : undefined)
  const confirmed = rows.filter((s) => s.stage === 'confirmed'),
    billed = sum(confirmed.map((s) => s.billed)),
    paid = sum(confirmed.map((s) => s.paid))
  const rate = billed ? String((paid * 100n) / billed) + '%' : '—'
  const next = confirmed.find((s) => remaining(s) > 0n)
  const candidates = (s: Statement) =>
    data?.payments.filter(
      (p) => s.stage === 'confirmed' && p.card_id === s.card_id && available(p) > 0n && remaining(s) > 0n,
    ) || []
  const alerts = rows
    .flatMap((s) => {
      const list: { priority: number; text: string; row: Statement; tab: string }[] = []
      const days = (Date.parse(s.due) - Date.parse(date)) / 86400000
      if (s.stage === 'confirmed' && remaining(s) > 0n && days <= 3)
        list.push({
          priority: days < 0 ? 0 : 1,
          text: days < 0 ? '미납 확인 필요' : days === 0 ? '오늘 결제 예정' : '결제일 D-' + days,
          row: s,
          tab: '납부 현황',
        })
      if (candidates(s).length)
        list.push({ priority: 2, text: '납부 후보 ' + candidates(s).length + '건', row: s, tab: '납부 현황' })
      if (verification(s) === '차이 발생' || s.stage === 'review')
        list.push({
          priority: s.stage === 'review' ? 4 : 3,
          text: s.stage === 'review' ? '파일 검토 대기' : '청구액 차이 확인',
          row: s,
          tab: '명세서 관리',
        })
      return list
    })
    .sort((a, b) => a.priority - b.priority)
  const filtered = rows
    .filter((s) => (name(s.card_id) + ' ' + paymentStatus(s, date) + ' ' + stageName(s)).includes(query))
    .sort((a, b) =>
      sort === '청구액'
        ? Number(BigInt(b.billed) - BigInt(a.billed))
        : sort === '카드명'
          ? name(a.card_id).localeCompare(name(b.card_id))
          : sort === '납부 상태'
            ? paymentStatus(a, date).localeCompare(paymentStatus(b, date))
            : sort === '확정 상태'
              ? a.stage.localeCompare(b.stage)
              : a.due.localeCompare(b.due),
    )
  const pageIndex = Math.min(page, Math.max(0, Math.ceil(filtered.length / 10) - 1))
  const detailPanel = (s: Statement) => (
    <>
      <small>
        {s.month} 납부월 · {stageName(s)}
      </small>
      <h2>{name(s.card_id)}</h2>
      <strong className="iv-valuation">{won(s.stage === 'confirmed' ? s.billed : linesTotal(s))}</strong>
      <dl className="iv-metrics">
        {[
          ['이용 기간', s.start && s.end ? s.start + ' ~ ' + s.end : '미등록'],
          ['납부 완료', won(s.paid)],
          ['남은 납부액', s.stage === 'confirmed' ? won(remaining(s)) : '확정 전'],
          ['결제일', s.due],
          ['납부 계좌', name(s.bank_id)],
          ['청구 항목', s.items.length + '건'],
          ['청구 대조', verification(s)],
          ...(s.benefit != null ? [['확인된 혜택', won(s.benefit)]] : []),
          ['근거', s.source],
        ].map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <div className="iv-tools">
        {!detail && (
          <Link className="button" href={href(s.id)}>
            명세서 상세 보기
          </Link>
        )}
        <button className="outline" onClick={() => open('edit')}>
          수정·파일 검토
        </button>
        {s.stage === 'confirmed' && (
          <button className="outline" onClick={() => open('pay')}>
            납부 연결
          </button>
        )}
      </div>
    </>
  )
  const previous = data?.history.filter((r) => r.month === monthOffset(month, -1)) || [],
    prior = sum(previous.map((r) => r.billed))
  const delta = billed - prior
  const changes = confirmed
    .map((s) => ({
      s,
      d: BigInt(s.billed) - sum(previous.filter((r) => r.card_id === s.card_id).map((r) => r.billed)),
    }))
    .sort((a, b) => Number(b.d - a.d))
  const compare = !!previous.length && !!confirmed.length
  const insight = compare
    ? '전월 대비 확정 청구액이 ' +
      won(delta < 0n ? -delta : delta) +
      (delta < 0n ? ' 감소했습니다.' : delta > 0n ? ' 증가했습니다.' : ' 변동했습니다.')
    : '전월 비교에 필요한 확정 명세서가 부족합니다.'
  return (
    <div className="iv-page cs-page">
      <header className="iv-header">
        <div>
          <small>
            {demo ? '브라우저 샘플' : '카드 정산'} · {month} 납부월
          </small>
          <h1>{detail ? '명세서 상세' : '카드 명세서·납부'}</h1>
        </div>
        <div className="iv-tools">
          {detail ? (
            <Link href={href()}>명세서 목록</Link>
          ) : (
            <>
              <label>
                납부월{' '}
                <input
                  type="month"
                  value={month}
                  onChange={(e) => {
                    if (isBudgetMonth(e.target.value)) {
                      paginate(0)
                      navigate({ month: e.target.value, selected: '' })
                    }
                  }}
                />
              </label>
              <button onClick={() => open('new')} disabled={!data}>
                명세서 등록
              </button>
            </>
          )}
        </div>
      </header>
      {error && (
        <p role="alert">
          {error} <button onClick={reload}>다시 조회</button>
        </p>
      )}
      {!data ? (
        !error && <p role="status">명세서를 불러오는 중입니다.</p>
      ) : detail ? (
        selected ? (
          <>
            <section className="iv-panel">{detailPanel(selected)}</section>
            <section className="iv-panel">
              <div className="iv-header">
                <h2>청구 항목 대조</h2>
                <label>
                  청구 유형{' '}
                  <select value={filter} onChange={(e) => filterBy(e.target.value)}>
                    {['전체', ...kinds].map((k) => (
                      <option key={k}>{k}</option>
                    ))}
                  </select>
                </label>
              </div>
              <p>
                카드사 확정액 {selected.stage === 'confirmed' ? won(selected.billed) : '확정 전'} · 항목 합계{' '}
                {won(linesTotal(selected))} · 차이{' '}
                {selected.stage === 'confirmed' && selected.items.length
                  ? won(BigInt(selected.billed) - linesTotal(selected))
                  : '검증 불가'}
              </p>
              <div className="cs-scroll">
                <table>
                  <thead>
                    <tr>
                      {['거래일', '가맹점', '유형', '원거래 금액', '이번 청구액', '회차', '원거래'].map(
                        (h) => (
                          <th key={h}>{h}</th>
                        ),
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {selected.items
                      .filter((l) => filter === '전체' || l.kind === filter)
                      .map((l, i) => (
                        <tr key={i}>
                          <td>{l.date}</td>
                          <td>{l.merchant}</td>
                          <td>{l.kind}</td>
                          <td>{won(l.original)}</td>
                          <td>{won(l.amount)}</td>
                          <td>
                            {l.round || '—'}
                            {l.kind === '할부' && l.outstanding != null && (
                              <small>남은 원금 {won(l.outstanding)}</small>
                            )}
                          </td>
                          <td>
                            {l.tx ? (
                              <Link
                                href={
                                  '/transactions?tab=history&id=' +
                                  encodeURIComponent(l.tx) +
                                  '&month=' +
                                  l.date.slice(0, 7) +
                                  (demo ? '&mode=demo' : '')
                                }
                              >
                                연결 거래
                              </Link>
                            ) : (
                              l.match || '미연결'
                            )}
                            {l.originalTx && (
                              <small>
                                <Link
                                  href={
                                    '/transactions?tab=history&id=' +
                                    encodeURIComponent(l.originalTx) +
                                    (demo ? '&mode=demo' : '')
                                  }
                                >
                                  환불 원구매
                                </Link>
                              </small>
                            )}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
              {!selected.items.length && <p>등록된 청구 항목이 없습니다.</p>}
            </section>
          </>
        ) : (
          <p>해당 납부월에서 명세서를 찾을 수 없습니다.</p>
        )
      ) : (
        <>
          <section className="iv-summary">
            {[
              ['총 확정 청구액', won(billed)],
              ['남은 납부액', won(billed - paid)],
              ['납부 완료액', won(paid)],
              ['다음 납부일', next?.due || '—'],
            ].map(([k, v], i) => (
              <div key={k}>
                <span>{k}</span>
                {i === 0 ? <strong>{v}</strong> : <b>{v}</b>}
                {i === 2 && <small>진행률 {rate}</small>}
              </div>
            ))}
          </section>
          {(data.accounts.filter((a) => a.kind === 'liability').length > confirmed.length ||
            rows.some((s) => s.stage !== 'confirmed')) && (
            <small>
              미확정 카드가 있습니다. 예상 청구액{' '}
              {won(rows.filter((s) => s.stage !== 'confirmed').reduce((v, s) => v + linesTotal(s), 0n))}은
              확정 합계에서 제외합니다.
            </small>
          )}
          {!!alerts.length && (
            <div className="cs-alerts">
              {alerts.slice(0, 2).map((a) => (
                <button
                  className="outline"
                  key={a.row.id + a.text}
                  onClick={() => navigate({ tab: a.tab, selected: a.row.id })}
                >
                  {name(a.row.card_id)} · {a.text}
                </button>
              ))}
              <button className="outline" onClick={() => open('alerts')}>
                전체 알림 {alerts.length}
              </button>
            </div>
          )}
          <nav className="iv-tabs" aria-label="명세서 관리 메뉴">
            {['명세서 관리', '납부 현황', '청구 분석'].map((t) => (
              <button aria-pressed={tab === t} key={t} onClick={() => navigate({ tab: t })}>
                {t}
              </button>
            ))}
          </nav>
          {tab === '납부 현황' && data.payments.some((p) => available(p) > 0n) && (
            <details>
              <summary>미배정 출금·선납 잔액 보기</summary>
              {data.payments
                .filter((p) => available(p) > 0n)
                .map((p) => (
                  <p key={p.id}>
                    {p.date} · {name(p.card_id)} · {name(p.bank)} · {won(available(p))} 미배정
                  </p>
                ))}
            </details>
          )}
          {analysis && !result?.analysis ? (
            <p role="status">청구 분석을 불러오는 중입니다.</p>
          ) : tab === '청구 분석' ? (
            <section className="iv-panel">
              <h2>청구 변화</h2>
              <p>{insight}</p>
              {compare && changes[0]?.d > 0n && (
                <p>
                  증가액이 가장 큰 카드는 {name(changes[0].s.card_id)}입니다. 전월보다 {won(changes[0].d)}{' '}
                  증가했습니다.
                </p>
              )}
              <p>
                향후 할부 예정 원금 {data.future != null ? won(data.future) : '산정 보류'} · 확보한 확정
                명세서 기준
              </p>
              {confirmed.map((s) => (
                <p key={s.id}>
                  {name(s.card_id)} · {paymentStatus(s, date)} · {won(s.paid)} 납부
                </p>
              ))}
              <div className="iv-tools">
                <button className="outline" onClick={() => expand(!expanded)}>
                  상세 분석 {expanded ? '닫기' : '보기'}
                </button>
                <button
                  onClick={() =>
                    window.dispatchEvent(
                      new CustomEvent('finance-assistant:open', {
                        detail:
                          month +
                          ' 카드 명세서·납부 분석. ' +
                          (selected ? name(selected.card_id) + ' ' + stageName(selected) + '. ' : '') +
                          insight,
                      }),
                    )
                  }
                >
                  AI에게 자세히 질문하기
                </button>
              </div>
              {expanded && (
                <div className="cs-scroll">
                  <div className="cs-bars" role="img" aria-label="최근 6개월 확정 청구액 추이">
                    {Array.from({ length: 6 }, (_, i) => monthOffset(month, i - 5)).map((m) => {
                      const h = data.history.filter((s) => s.month === m),
                        v = sum(h.map((s) => s.billed))
                      const peak = data.history.reduce((max, s) => {
                        const n = sum(data.history.filter((r) => r.month === s.month).map((r) => r.billed))
                        return n > max ? n : max
                      }, 0n)
                      return (
                        <div key={m}>
                          <span
                            title={h.length ? won(v) : '미등록'}
                            style={{ height: peak ? String((v * 80n) / peak) + 'px' : '0' }}
                          />
                          <small>{m.slice(5)}월</small>
                        </div>
                      )
                    })}
                  </div>
                  <table>
                    <thead>
                      <tr>
                        <th>납부월</th>
                        <th>카드별 청구액</th>
                        <th>총 청구액</th>
                        <th>증감률</th>
                        <th>납부율</th>
                      </tr>
                    </thead>
                    <tbody>
                      {Array.from({ length: 6 }, (_, i) => monthOffset(month, i - 5)).map((m) => {
                        const h = data.history.filter((s) => s.month === m),
                          v = sum(h.map((s) => s.billed)),
                          prev = sum(
                            data.history.filter((s) => s.month === monthOffset(m, -1)).map((s) => s.billed),
                          )
                        return (
                          <tr key={m}>
                            <td>{m}</td>
                            <td>
                              {h.map((s) => name(s.card_id) + ' ' + won(s.billed)).join(' · ') || '미등록'}
                            </td>
                            <td>{h.length ? won(v) : '—'}</td>
                            <td>{h.length && prev > 0n ? String(((v - prev) * 100n) / prev) + '%' : '—'}</td>
                            <td>{v > 0n ? String((sum(h.map((s) => s.paid)) * 100n) / v) + '%' : '—'}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          ) : (
            <div className="cs-grid">
              <section className="iv-panel">
                <div className="iv-header">
                  <h2>{tab === '납부 현황' ? '납부 일정' : '카드별 명세서'}</h2>
                  {tab !== '납부 현황' && (
                    <div className="iv-tools">
                      <input
                        aria-label="카드 또는 상태 검색"
                        placeholder="카드·상태 검색"
                        value={query}
                        onChange={(e) => {
                          search(e.target.value)
                          paginate(0)
                        }}
                      />
                      <select aria-label="정렬" value={sort} onChange={(e) => order(e.target.value)}>
                        {['결제일', '청구액', '카드명', '납부 상태', '확정 상태'].map((k) => (
                          <option key={k}>{k}</option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
                <div className="cs-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>카드 / 납부월</th>
                        <th>청구액</th>
                        <th>결제일</th>
                        <th>납부 상태 / 잔액</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(tab === '납부 현황'
                        ? confirmed
                        : filtered.slice(pageIndex * 10, pageIndex * 10 + 10)
                      ).map((s) => (
                        <tr key={s.id} aria-selected={s.id === selected?.id}>
                          <td>
                            <button
                              className="cs-select"
                              onClick={() =>
                                window.matchMedia('(max-width:600px)').matches
                                  ? router.push(href(s.id, { selected: s.id }))
                                  : navigate({ selected: s.id })
                              }
                            >
                              {name(s.card_id)}
                            </button>
                            <small>
                              {s.month} · {stageName(s)}
                            </small>
                          </td>
                          <td>{won(s.stage === 'confirmed' ? s.billed : linesTotal(s))}</td>
                          <td>{s.due}</td>
                          <td>
                            {paymentStatus(s, date)}
                            <small>
                              {s.stage === 'confirmed' ? won(remaining(s)) : '확정 전'}
                              {candidates(s).length ? ' · 후보 ' + candidates(s).length + '건' : ''}
                            </small>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {!(tab === '납부 현황' ? confirmed : filtered).length && (
                  <p>
                    {rows.length
                      ? '조건에 맞는 명세서가 없습니다.'
                      : '등록한 명세서가 없습니다. 카드사 청구 정보를 등록하거나 기존 거래에서 예상 명세서를 만드세요.'}
                  </p>
                )}
                {tab !== '납부 현황' && filtered.length > 10 && (
                  <div className="iv-tools">
                    <button disabled={!pageIndex} onClick={() => paginate(pageIndex - 1)}>
                      이전
                    </button>
                    {pageIndex + 1} / {Math.ceil(filtered.length / 10)}
                    <button
                      disabled={(pageIndex + 1) * 10 >= filtered.length}
                      onClick={() => paginate(pageIndex + 1)}
                    >
                      다음
                    </button>
                  </div>
                )}
              </section>
              {selected && <aside className="iv-panel">{detailPanel(selected)}</aside>}
            </div>
          )}
        </>
      )}
      {dialog === 'alerts' && (
        <Modal title="전체 알림" close={() => open('')}>
          {alerts.map((a) => (
            <p key={a.text + a.row.id}>
              <button
                className="outline"
                onClick={() => {
                  open('')
                  navigate({ tab: a.tab, selected: a.row.id })
                }}
              >
                {name(a.row.card_id)} · {a.text}
              </button>
            </p>
          ))}
        </Modal>
      )}
      {(dialog === 'new' || dialog === 'edit') && data && (
        <Modal title={dialog === 'new' ? '명세서 등록' : '명세서 수정·검토'} close={() => open('')}>
          <Editor
            initial={dialog === 'edit' ? selected : undefined}
            month={month}
            data={data}
            demo={demo}
            onSave={(statement) => save({ action: 'save', statement })}
          />
        </Modal>
      )}
      {dialog === 'pay' && data && selected && (
        <Modal title={name(selected.card_id) + ' 납부 확인'} close={() => open('')}>
          <PaymentForm s={selected} data={data} save={save} />
        </Modal>
      )}
    </div>
  )
}
