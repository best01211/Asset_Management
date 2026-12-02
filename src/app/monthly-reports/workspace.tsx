'use client'
import { useEffect, useState, useMemo } from 'react'
import { useSearchParams } from 'next/navigation'
import { isBudgetMonth } from '@/lib/monthly-budget'
import { today } from '@/lib/local-finance'
import { analyze, won, diff, percent, shiftMonth, documentRows } from '@/lib/period-analysis'
import { CategoryRing, sliceColor } from './category-ring'
import { Archive } from './archive'
import { PeriodComparison } from './comparison'
import { kinds, dayOf, keyOf } from '@/lib/investment-book'
import { kindLabels } from '@/lib/transaction-history'
import { closingBasis, type Snapshot } from '@/lib/monthly-report'
import { read, closeMonth, type Closing } from './data'

function comparison(period: string, saved: Snapshot, current: Snapshot) {
  function entries(s: Snapshot) {
    const counts = new Map<string, number>()
    return new Map(
      documentRows(period, s, null, [0, 1, 2, 3, 4, 5])
        .slice(1)
        .map(([section, label, value]) => {
          const group = JSON.stringify([section, label]),
            i = counts.get(group) || 0
          counts.set(group, i + 1)
          return [group + i, { section, label, value }]
        }),
    )
  }
  const a = entries(saved),
    b = entries(current)
  return [...new Set([...a.keys(), ...b.keys()])]
    .filter((k) => a.get(k)?.value !== b.get(k)?.value)
    .map((k) => ({
      key: k,
      item: a.get(k) || b.get(k)!,
      before: a.get(k)?.value ?? '—',
      after: b.get(k)?.value ?? '—',
    }))
}
const formatValue = (value: string) => (/^-?\d+$/.test(value) ? BigInt(value).toLocaleString('ko-KR') : value)
export default function Reports({ demo }: { demo: boolean }) {
  const params = useSearchParams(),
    raw = params.get('month'),
    month =
      raw &&
      (/^\d{4}$/.test(raw) || isBudgetMonth(raw)) &&
      raw >= '1900' &&
      raw <= today().slice(0, raw.length)
        ? raw
        : today().slice(0, 7)
  const input = params.get('version'),
    version = input && /^[1-9]\d*$/.test(input) ? Number(input) : null
  const [result, set] = useState<{ key: string; state: Closing }>(),
    [error, fail] = useState(''),
    [notice, message] = useState(''),
    [revision, reload] = useState(0),
    [busy, working] = useState(false)
  const key = month + '/' + version
  useEffect(() => {
    let live = true
    read(demo, month, version)
      .then((state) => {
        if (live) {
          set({ key, state })
          fail('')
        }
      })
      .catch((e) => {
        if (live) {
          set(undefined)
          fail(e.message)
        }
      })
    return () => {
      live = false
    }
  }, [demo, month, version, key, revision])
  function choose(m: string, v: number | null) {
    const url = new URL(window.location.href)
    url.searchParams.set('month', m)
    if (v) url.searchParams.set('version', String(v))
    else url.searchParams.delete('version')
    window.history.replaceState(null, '', url)
    fail('')
    message('')
  }
  const state = result?.key === key ? result.state : undefined,
    snapshot = version ? state?.saved?.snapshot : state?.current
  const changes = useMemo(
    () => (state?.saved ? comparison(month, state.saved.snapshot, state.current) : []),
    [month, state],
  )
  const changedAmounts = changes.filter(c => /^-?\d+$/.test(c.before) && /^-?\d+$/.test(c.after))
  const spendingChange = state?.saved ? BigInt(state.current.ledger.spending_minor) - BigInt(state.saved.snapshot.ledger.spending_minor) : 0n
  const firstAmount = changedAmounts.find(c => c.item.section === '카드 명세서') || changedAmounts.find(c => c.item.label !== '미확인 계좌 수')
  const delta = spendingChange || (firstAmount ? BigInt(firstAmount.after) - BigInt(firstAmount.before) : 0n)
  const changeTitle = delta
    ? (spendingChange ? '소비가 ' : firstAmount!.item.label + ' 금액이 ') + won(String(delta < 0n ? -delta : delta)) + (delta < 0n ? ' 줄었습니다' : ' 늘었습니다')
    : changes.length ? '자료가 추가되거나 집계 결과가 바뀌었습니다' : '결산에 사용한 기록이 바뀌었습니다'
  async function save() {
    if (!state) return
    working(true)
    fail('')
    try {
      const next = await closeMonth(demo, month, state.latest_version)
      choose(month, next.latest_version)
      set({ key: month + '/' + next.latest_version, state: next })
      message('결산 버전 ' + next.latest_version + '을 저장했습니다.')
    } catch (e) {
      fail(String(e))
      reload((n) => n + 1)
    } finally {
      working(false)
    }
  }

  const [tab, setTab] = useState('결산 분석'),
    [view, setView] = useState('수입·지출'),
    [flow, setFlow] = useState('지출'),
    [selected, pick] = useState(''),
    [expanded, expand] = useState(false),
    [review, reviewing] = useState(false),
    [mobileDetail, showDetail] = useState(false)
  const annual = month.length === 4,
    now = today().slice(0, month.length),
    prior = annual ? String(Number(month) - 1) : shiftMonth(month, -1)
  const [priorData, keepPrior] = useState<{ period: string; s: Snapshot }>()
  useEffect(() => {
    let live = true
    if (prior >= '1900')
      read(demo, prior, null)
        .then((r) => {
          if (live) keepPrior({ period: prior, s: r.current })
        })
        .catch(() => {})
    return () => {
      live = false
    }
  }, [demo, prior, revision])
  const previous = priorData?.period === prior ? priorData.s : undefined
  const a = useMemo(() => (snapshot ? analyze(month, snapshot) : null), [month, snapshot])
  const items = (flow === '지출' ? snapshot?.ledger.categories : a?.incomeBuckets) || []
  const ranked = items
    .filter((c) => BigInt(c.amount_minor) !== 0n)
    .sort((a, b) =>
      BigInt(b.amount_minor) > BigInt(a.amount_minor)
        ? 1
        : BigInt(b.amount_minor) < BigInt(a.amount_minor)
          ? -1
          : 0,
    )
  const category = ranked.find((c) => (c.id || c.name) === selected) || ranked[0]
  const topSpend = snapshot?.ledger.categories
    .filter((c) => BigInt(c.amount_minor) > 0n)
    .sort((x, y) =>
      BigInt(x.amount_minor) > BigInt(y.amount_minor)
        ? -1
        : BigInt(x.amount_minor) < BigInt(y.amount_minor)
          ? 1
          : 0,
    )[0]
  const comparable =
    previous &&
    (previous.accounts.some((c) => c.balance_minor !== null) ||
      previous.ledger.categories.some((c) => BigInt(c.amount_minor) !== 0n))
  const spendChange = comparable ? diff(a?.expense, previous?.ledger.spending_minor) : null
  const selectCategory = (key: string) => {
    pick(key)
    showDetail(true)
  }
  const count = category?.count ?? snapshot?.category_counts?.[category?.id || '']
  const asset = a?.assets.find((c) => c.key === selected) || a?.assets[0]
  const causes = new Map<string, bigint>()
  for (const m of snapshot?.movements || [])
    if (m.account_id === asset?.key) causes.set(m.kind, (causes.get(m.kind) || 0n) + BigInt(m.amount))
  const trades = snapshot?.investment?.events.filter(
    (e) =>
      !e.cancelled &&
      dayOf(e.at) >= a!.start &&
      dayOf(e.at) <= a!.end &&
      asset?.key === 'inv:' + keyOf(e.symbol, e.currency),
  )
  const total = flow === '지출' ? a?.expense : a?.income
  const positiveSum = ranked
    .reduce((sum, c) => {
      const n = BigInt(c.amount_minor)
      return n > 0n ? sum + n : sum
    }, 0n)
    .toString()
  const share = (amount: string) =>
    flow === '지출'
      ? BigInt(amount) > 0n
        ? percent(amount, positiveSum)
        : '환불'
      : percent(amount, total || null)
  const max = ranked.reduce((m, c) => {
    const n = BigInt(c.amount_minor)
    return n > m ? n : -n > m ? -n : m
  }, 0n)
  const oldCat = (flow === '지출' ? previous?.ledger.categories : previous?.income)?.find(
    (c) => (c.id || c.name) === (category?.id || category?.name),
  )
  const path = (page: string) =>
    '/' +
    page +
    '?' +
    new URLSearchParams({ mode: demo ? 'demo' : 'connected', month, ...(annual ? { year: month } : {}) })
  const catLink =
    category?.id === 'investment-dividend'
      ? path('investments/history')
      : path('transactions') +
        '&type=' +
        (flow === '지출' ? 'expense' : 'income') +
        '&category=' +
        encodeURIComponent(category?.id || '')
  const status =
    version && state && version < state.latest_version
      ? '이전 확정 v' + version
      : state?.latest_version
        ? state.changed
          ? '확정 이후 변경 감지'
          : '확정 v' + state.latest_version
        : '미확정'
  return (
    <div className="iv-page">
      <header className="iv-header">
        <div>
          <small>{demo ? '브라우저 샘플' : '금융 원장'}</small>
          <h1>결산·보고서</h1>
        </div>
        <div className="iv-tools mr-period-controls">
          <label>
            <span>결산 주기</span>
            <select
              aria-label="결산 주기"
              value={annual ? '연간' : '월간'}
              onChange={(e) => {
                choose(
                  e.target.value === '연간'
                    ? month.slice(0, 4)
                    : month + '-' + (month === today().slice(0, 4) ? today().slice(5, 7) : '12'),
                  null,
                )
                reviewing(false)
              }}
            >
              <option>월간</option>
              <option>연간</option>
            </select>
          </label>
          <label>
            <span>{annual ? '조회 연도' : '조회 월'}</span>
            {annual ? (
              <select aria-label="조회 연도" value={month} onChange={(e) => choose(e.target.value, null)}>
                {Array.from({ length: Number(today().slice(0, 4)) - 1899 }, (_, i) => (
                  <option key={i}>{Number(today().slice(0, 4)) - i}</option>
                ))}
              </select>
            ) : (
              <input
                aria-label="조회 월"
                type="month"
                min="1900-01"
                max={today().slice(0, 7)}
                value={month}
                onChange={(e) => {
                  if (isBudgetMonth(e.target.value) && e.target.value <= now) choose(e.target.value, null)
                }}
              />
            )}
          </label>
          <label>
            <span>조회 기준</span>
            <select
              aria-label="조회 기준"
              value={version || ''}
              onChange={(e) => choose(month, Number(e.target.value) || null)}
            >
              <option value="">{closingBasis(null)}</option>
              {Array.from({ length: state?.latest_version || 0 }, (_, i) => state!.latest_version - i).map(
                (v) => (
                  <option key={v} value={v}>
                    {closingBasis(v)}
                  </option>
                ),
              )}
            </select>
          </label>
        </div>
      </header>
      {error && (
        <p role="alert">
          {error}{' '}
          <button
            onClick={() => {
              choose(month, null)
              reload((n) => n + 1)
            }}
          >
            다시 조회
          </button>
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {a && state && snapshot ? (
        <>
          <section className="iv-panel mr-summary">
            <div className="iv-header">
              <span className="mr-label">
                <b className="mr-period">
                  {month.replace('-', '년 ')}
                  {annual ? '년' : '월'} 결산
                </b>{' '}
                {closingBasis(version)} · {status}
                {month === now ? ' · 진행 중' : ''}
              </span>
              <button className="outline" onClick={() => reviewing(!review)}>
                {review ? '검토 닫기' : state.saved ? '변경 검토' : '결산 확정'}
              </button>
            </div>
            {state.saved && state.changed && <button className="mr-change-alert" aria-expanded={review} aria-controls="closing-review" onClick={()=>reviewing(!review)}>
              <span>v{state.saved.version} 확정 후 {changeTitle}</span><small>{review?'상세 닫기':'변경 항목 보기'} ›</small>
            </button>}
            <div className="mr-kpis">
              <div>
                <span>
                  {a.surplus === null
                    ? '수입 − 소비'
                    : BigInt(a.surplus) < 0n
                      ? '수입보다 더 쓴 금액'
                      : '소비 후 남은 수입'}
                </span>
                <strong>{won(a.surplus?.replace('-', ''))}</strong>
                <small>
                  수입 {won(a.income)} − 소비 {won(a.expense)}
                </small>
              </div>
              <div>
                <span>기간 순자산 변화</span>
                <strong>{won(a.change)}</strong>
                <small>
                  {a.change === null
                    ? '기초·기말 잔액 또는 평가 자료 확인 필요'
                    : '기말 순자산 ' + won(a.after)}
                </small>
              </div>
            </div>
            <div className="mr-metrics">
              <span>
                구매액 <b>{won(snapshot.ledger.gross_spending_minor)}</b>
              </span>
              <span>
                환불 <b>{won(snapshot.ledger.refund_minor)}</b>
              </span>
              <span>
                예산 잔여액 <b>{won(a.budget)}</b>
              </span>
            </div>
          </section>
          {review && (
            <section className="iv-panel" id="closing-review">
              <h2>확정본과 최신 거래 비교</h2>
              <p>
                {month === now
                  ? '진행 중인 기간입니다. 종료 후 확정할 수 있습니다.'
                  : a.change === null
                    ? '기초·기말 평가 자료가 부족합니다. 확인 가능한 항목으로 결산을 보관합니다.'
                    : '확인한 원장과 평가 기준을 새 버전으로 보관합니다.'}
              </p>
              {changes.length ? (
                <table>
                  <thead>
                    <tr>
                      <th>항목</th>
                      <th>저장 당시</th>
                      <th>최신 거래 기준</th>
                    </tr>
                  </thead>
                  <tbody>
                    {changes.map((c) => (
                      <tr key={c.key}>
                        <td>
                          {c.item.section} · {c.item.label}
                        </td>
                        <td>{formatValue(c.before)}</td>
                        <td>{formatValue(c.after)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p>
                  {state.saved
                    ? state.changed
                      ? '원본 기록 또는 집계 정책이 변경되었습니다.'
                      : '저장 당시와 최신 거래 집계가 일치합니다.'
                    : '첫 결산 버전입니다.'}
                </p>
              )}
              <button disabled={busy || !!version || month === now || state.changed === false} onClick={save}>
                {state.latest_version ? '차이 검토 후 재확정' : '최신 거래로 결산 확정'}
              </button>
              {version && (
                <button className="outline" onClick={() => choose(month, null)}>
                  최신 거래 기준으로 검토
                </button>
              )}
            </section>
          )}
          <nav className="iv-tabs" aria-label="결산 메뉴">
            {['결산 분석', '보고서 관리'].map((t) => (
              <button key={t} aria-pressed={t === tab} onClick={() => setTab(t)}>
                {t}
              </button>
            ))}
          </nav>
          {tab === '보고서 관리' ? (
            <Archive
              key={month}
              demo={demo}
              period={month}
              snapshot={snapshot}
              version={version}
              latest={state.latest_version}
              changed={state.latest_changed ?? state.changed}
              previous={previous}
              onRefresh={() => reload((n) => n + 1)}
              basisDate={version ? state.saved?.created_at : undefined}
              latestSnapshot={
                state.saved?.version === state.latest_version ? state.saved.snapshot : undefined
              }
            />
          ) : (
            <>
              <nav className="mr-nav" aria-label="분석 영역">
                {['수입·지출', '자산·부채', '기간 비교', 'AI 인사이트'].map((t) => (
                  <button
                    key={t}
                    aria-pressed={view === t}
                    onClick={() => {
                      showDetail(false)
                      setView(t)
                      pick('')
                    }}
                  >
                    {t}
                  </button>
                ))}
              </nav>
              {view === '수입·지출' && (
                <section className="iv-panel">
                  <header className="iv-header">
                    <h2>카테고리별 {flow}</h2>
                    <div className="mr-nav">
                      {['지출', '수입'].map((t) => (
                        <button
                          key={t}
                          aria-pressed={flow === t}
                          onClick={() => {
                            setFlow(t)
                            pick('')
                          }}
                        >
                          {t}
                        </button>
                      ))}
                    </div>
                  </header>
                  <div className="mr-split">
                    <div>
                      {flow === '지출' && ranked.length > 0 && (
                        <CategoryRing items={ranked} selected={category} pick={selectCategory} />
                      )}
                      {ranked.length ? (
                        (expanded ? ranked : ranked.slice(0, 8)).map((c, i) => (
                          <button
                            className={flow === '지출' ? 'mr-bar mr-legend' : 'mr-bar'}
                            aria-pressed={category === c}
                            key={c.id || c.name}
                            onClick={() => {
                              pick(c.id || c.name)
                              showDetail(true)
                            }}
                          >
                            <span>
                              {flow === '지출' && (
                                <em
                                  style={{
                                    background: BigInt(c.amount_minor) > 0n ? sliceColor(i) : '#929096',
                                  }}
                                />
                              )}
                              {c.name}
                            </span>
                            <b>{won(c.amount_minor)}</b>
                            <small>{share(c.amount_minor)}</small>
                            {flow === '수입' && (
                              <i
                                style={{
                                  width: Math.abs(Number((BigInt(c.amount_minor) * 1000n) / max)) / 10 + '%',
                                }}
                              />
                            )}
                          </button>
                        ))
                      ) : (
                        <p>
                          {flow === '수입' && !snapshot.income
                            ? '이 버전에는 수입 자료가 없습니다.'
                            : '조회 기간의 확정 ' + flow + ' 항목이 없습니다.'}
                        </p>
                      )}
                      {ranked.length > 8 && (
                        <button onClick={() => expand(!expanded)}>{expanded ? '접기' : '전체 보기'}</button>
                      )}
                    </div>
                    {category && (
                      <aside className={'mr-detail mr-adaptive ' + (mobileDetail ? 'mr-open' : '')}>
                        <button className="mr-dismiss" onClick={() => showDetail(false)}>
                          상세 닫기
                        </button>
                        <small>카테고리 상세</small>
                        <h3>{category.name}</h3>
                        <strong>{won(category.amount_minor)}</strong>
                        <p>
                          {flow === '지출' ? '도표 비중' : '전체 비중'} {share(category.amount_minor)}
                        </p>
                        <p>
                          거래 {count ?? '미확인'}건 · 평균{' '}
                          {won(count ? String(BigInt(category.amount_minor) / BigInt(count)) : null)}
                        </p>
                        <p>직전 기간 대비 {won(diff(category.amount_minor, oldCat?.amount_minor))}</p>
                        <a href={catLink}>관련 거래 보기 →</a>
                      </aside>
                    )}
                  </div>
                </section>
              )}
              {view === '자산·부채' && (
                <section className="iv-panel">
                  <h2>자산·부채 기초·기말 비교</h2>
                  <div className="mr-split">
                    <div className="mr-scroll">
                      <table>
                        <thead>
                          <tr>
                            {['항목', '기초', '기말', '증감', '증감률'].map((t) => (
                              <th key={t}>{t}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {a.assets.map((c) => (
                            <tr key={c.key}>
                              <td>
                                <button
                                  className="mr-link"
                                  onClick={() => {
                                    pick(c.key)
                                    showDetail(true)
                                  }}
                                >
                                  {c.name}
                                </button>
                              </td>
                              <td>{won(c.lo)}</td>
                              <td>{won(c.hi)}</td>
                              <td>{won(c.change)}</td>
                              <td>{percent(c.change, c.lo)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {asset && (
                      <aside className={'mr-detail mr-adaptive ' + (mobileDetail ? 'mr-open' : '')}>
                        <button className="mr-dismiss" onClick={() => showDetail(false)}>
                          상세 닫기
                        </button>
                        <small>{asset.kind === 'asset' ? '자산' : '부채'} 변화 상세</small>
                        <h3>{asset.name}</h3>
                        <strong>{won(asset.change)}</strong>
                        <p>
                          순자산 기여{' '}
                          {won(
                            asset.change === null
                              ? null
                              : String(BigInt(asset.change) * (asset.kind === 'asset' ? 1n : -1n)),
                          )}
                        </p>
                        {[...causes].map(([kind, n]) => (
                          <p key={kind}>
                            {kindLabels[kind] || kind} · {won(String(n))}
                          </p>
                        ))}
                        {trades?.map((e) => (
                          <p key={e.id}>
                            {dayOf(e.at)} · {kinds[e.kind]} {e.gross} {e.currency}
                          </p>
                        ))}
                        <a
                          href={
                            asset.key.startsWith('inv:')
                              ? path('investments') + '&panel=analysis'
                              : path('account-activity')
                          }
                        >
                          관련 내역 보기 →
                        </a>
                      </aside>
                    )}
                  </div>
                  {a.performance && (
                    <details>
                      <summary>투자·외화 성과</summary>
                      {Object.entries(a.performance).map(([k, v]) => (
                        <p key={k}>
                          {k} · {won(v)}
                        </p>
                      ))}
                    </details>
                  )}
                </section>
              )}
              {view === '기간 비교' && (
                <PeriodComparison
                  key={month}
                  period={month}
                  demo={demo}
                  snapshot={snapshot}
                  version={version}
                />
              )}
              {view === 'AI 인사이트' && (
                <section className="iv-panel">
                  <h2>금융 결산 인사이트</h2>
                  <small>
                    {month} · {closingBasis(version)} · 규칙 기반 분석
                  </small>
                  <div className="mr-stories">
                    <article>
                      <small>소비 구성</small>
                      <h3>{topSpend ? topSpend.name + '에 가장 많이 썼습니다' : '확정 지출 집계'}</h3>
                      <p>
                        {topSpend
                          ? topSpend.name + ' 지출은 ' + won(topSpend.amount_minor) + '입니다.'
                          : '이 기간에는 양수인 카테고리 지출이 없습니다.'}{' '}
                        {spendChange !== null
                          ? '전체 소비는 직전 기간 ' +
                            won(previous!.ledger.spending_minor) +
                            '에서 ' +
                            won(a.expense) +
                            '으로 ' +
                            (BigInt(spendChange) === 0n
                              ? '같습니다.'
                              : won(spendChange.replace('-', '')) +
                                (BigInt(spendChange) > 0n ? ' 늘었습니다.' : ' 줄었습니다.'))
                          : '전체 소비는 ' + won(a.expense) + '입니다. 직전 기간과의 비교 자료가 부족합니다.'}
                      </p>
                      <button
                        className="mr-link"
                        onClick={() => {
                          setView('수입·지출')
                          setFlow('지출')
                          pick(topSpend?.id || topSpend?.name || '')
                        }}
                      >
                        카테고리별 지출 보기 →
                      </button>
                    </article>
                    <article>
                      <small>예산 점검</small>
                      <h3>
                        {a.budget === null
                          ? '예산 기준 미설정'
                          : BigInt(a.budget) < 0n
                            ? '소비가 예산을 초과했습니다'
                            : '예산 잔여액'}
                      </h3>
                      <p>
                        {a.budget === null
                          ? '확정 소비는 ' +
                            won(a.expense) +
                            '입니다. 이 기간에 설정한 전체 예산이 없어 예산 사용률을 계산할 수 없습니다.'
                          : '전체 예산 ' +
                            won(snapshot.budget.total?.amount_minor) +
                            ' 중 ' +
                            won(a.expense) +
                            '을 사용했습니다. ' +
                            (BigInt(a.budget) < 0n
                              ? '초과 금액은 ' + won(a.budget.slice(1))
                              : '남은 예산은 ' + won(a.budget)) +
                            '입니다.'}
                      </p>
                      <a href={path('budgets')}>예산 확인 →</a>
                    </article>
                    <article>
                      <small>자산 점검</small>
                      <h3>{a.change === null ? '평가 자료 검토 필요' : '기간 순자산 변화'}</h3>
                      <p>
                        {a.change === null
                          ? '순자산 변화를 계산하려면 기초와 기말의 자산·부채 평가액이 모두 필요합니다. 자산 상세에서 자료 부족으로 표시된 잔액과 투자 시세를 확인하세요.'
                          : '기초 순자산 ' +
                            won(diff(a.after, a.change)) +
                            '에서 기말 ' +
                            won(a.after) +
                            '으로 바뀌었습니다. 같은 기간 수입에서 소비를 뺀 금액은 ' +
                            won(a.surplus) +
                            '입니다.'}
                      </p>
                      <button className="mr-link" onClick={() => setView('자산·부채')}>
                        자산·부채 비교 →
                      </button>
                    </article>
                  </div>
                  <button
                    className="outline"
                    onClick={() =>
                      window.dispatchEvent(
                        new CustomEvent('finance-assistant:open', {
                          detail:
                            month +
                            ' ' +
                            (closingBasis(version)) +
                            ' 결산에서 예산 잔여액 ' +
                            won(a.budget) +
                            '과 순자산 변화 ' +
                            won(a.change) +
                            '를 설명해줘.',
                        }),
                      )
                    }
                  >
                    금융 비서에게 질문
                  </button>
                </section>
              )}
            </>
          )}
        </>
      ) : (
        !error && <p role="status">결산을 불러오는 중입니다.</p>
      )}
    </div>
  )
}
