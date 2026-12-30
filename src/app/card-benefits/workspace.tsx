'use client'
import Link from 'next/link'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { today as seoulToday } from '@/lib/local-finance'
import { isBudgetMonth } from '@/lib/monthly-budget'
import {
  benefitBook,
  everywhere,
  categoryGuide,
  lifecycle,
  monthOffset,
  reasonText,
  ruleConditions,
  ruleHow,
  ruleWhere,
  statementCheck,
  termsAt,
  won,
  type BenefitTerms,
  type BenefitWorkspace,
  needsPerformance,
  type MonthResult,
  type Performance,
} from '@/lib/card-benefits'
import { load, savePerformance, saveTerms, setOverseas } from './data'
import { PerformanceForm, TermsEditor } from './terms-editor'
import Modal from './modal'
import MonthlyReport from './monthly-report'
import CardImage from '../card-image'
import Places from './places'
import { PresetReview, TermsSummary } from './terms-view'
import { presetFor } from '@/lib/card-presets'
import GorillaBenefits, { type CardLink, type TermsSeed } from './gorilla-draft'

const tabs = ['어디서 쓸까', '혜택 현황', '월간 보고서', '약관 관리', '연회비·점검'] as const
type Tab = (typeof tabs)[number]

function TabNav({ tab, go }: { tab: Tab; go: (tab: Tab) => void }) {
  return (
    <nav className="iv-tabs" aria-label="카드 혜택 메뉴">
      {tabs.map((t) => (
        <button key={t} aria-pressed={tab === t} onClick={() => go(t)}>
          {t}
        </button>
      ))}
    </nav>
  )
}

const basisText = (p: Performance) =>
  p.basis === 'override'
    ? '카드사 인정 · ' + (p.source ?? '')
    : p.basis === 'partial'
      ? '원장 일부 기간 추정'
      : p.basis === 'ledger'
        ? '원장 추정'
        : '원장 기록 전'
const tierText = (r: Pick<MonthResult, 'terms' | 'tier' | 'prior'>) =>
  !r.terms ? '약관 없음' : !needsPerformance(r.terms) && r.terms.tiers.length === 1 ? '실적 조건 없음' : r.prior.amount === null && r.tier < 0 ? '실적 확인 필요' : r.tier < 0 ? '실적 미달' : r.terms.tiers.length > 1 ? r.tier + 1 + '구간' : '조건 충족'

function Progress({ result }: { result: MonthResult }) {
  const t = result.terms
  if (t && !needsPerformance(t) && t.tiers.length === 1) return <small>실적 조건 없음</small>
  if (!t || result.current.amount === null) return <small>진행률 산정 불가</small>
  const next = t.tiers[result.achieved + 1]
  if (!next) return <small>최고 구간 달성 · {won(result.current.amount)}</small>
  const target = BigInt(next.min_prior)
  const pct = target > 0n ? Number((result.current.amount * 100n) / target) : 100
  return (
    <div className="cb-progress">
      <span role="progressbar" aria-label="다음 구간 실적 진행률" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(pct, 100)}>
        <i style={{ width: Math.min(pct, 100) + '%' }} />
      </span>
      <small>
        {won(result.current.amount)} / {won(target)} · {result.gap !== null && result.gap > 0n ? won(result.gap) + ' 남음' : '달성'}
      </small>
    </div>
  )
}

type WalletCard = { card: BenefitWorkspace['cards'][number]; result: MonthResult }
type Guide = ReturnType<typeof categoryGuide>
type Alert = { card: string; tab: string; text: string }

// Each owned card as a tile: where to pay with it, at what rate, and how much room is left this month.
function Wallet({ cards, guide, name, selectedId, month, current, onSelect, alerts, onAlert, links }: {
  cards: WalletCard[]; guide: Guide; name: (id: string) => string; selectedId?: string; month: string; current: boolean; onSelect: (id: string) => void
  alerts: Alert[]; onAlert: (alert: Alert) => void; links: Record<string, CardLink>
}) {
  const best = new Map(guide.filter((g) => g.best).map((g) => [g.category.id, g.best!.card.id]))
  return (
    <section className="cb-wallet" aria-labelledby="cb-wallet-title">
      <div className="cb-wallet-head">
        <h2 id="cb-wallet-title">내 카드 {cards.length}장</h2>
        <small>어디서 쓰면 혜택을 받는지 · {month} 기준 · ★ 내 지출에 가장 유리한 카드</small>
      </div>
      <ul>
        {cards.map(({ card, result: r }) => {
          const active = !!r.terms && r.tier >= 0
          const uses = (r.terms?.rules ?? [])
            .map((rule) => ({
              key: rule.label,
              where: rule.unit || everywhere(rule) ? ruleWhere(rule, name, 4) : rule.label,
              rate: ruleHow(rule),
              top: rule.category_ids.some((id) => best.get(id) === card.id),
              order: rule.unit ? 1 : rule.flat ? Number((BigInt(rule.flat) * 10000n) / (BigInt(rule.min_purchase) || 10000n)) : rule.rate_bps,
              note: ruleConditions(rule).slice(0, 2).join(' · '),
            }))
            .sort((a, b) => Number(b.top) - Number(a.top) || b.order - a.order)
          const left = r.cap === null ? null : r.cap - r.used > 0n ? r.cap - r.used : 0n
          const flags = alerts.filter((a) => a.card === card.id).length
          if (card.id !== selectedId) {
            // Cards other than the selected one fold to one line: this month's benefit and where it pays best.
            const first = uses[0]
            return (
              <li key={card.id} className="cb-card" data-folded data-inactive={!active || undefined}>
                <div className="cb-card-top">
                  <CardImage src={links[card.id]?.image_url} name={card.name} size="xs" />
                  <button type="button" className="cb-card-name" aria-pressed={false} onClick={() => onSelect(card.id)}>
                    {card.name}
                  </button>
                  <b className="cb-card-total">{!r.terms ? '약관 미등록' : r.tier < 0 && r.prior.amount === null ? '산정 보류' : active ? won(r.total) : '혜택 없음'}</b>
                </div>
                {(first || flags > 0) && (
                  <p className="cb-card-brief">
                    {first && (
                      <span>
                        {first.top && <><i aria-hidden="true">★ </i><span className="home-visually-hidden">가장 유리: </span></>}
                        {first.where} <b>{first.rate}</b>
                        {uses.length > 1 && <small> 외 {uses.length - 1}곳</small>}
                      </span>
                    )}
                    {flags > 0 && <em>알림 {flags}</em>}
                  </p>
                )}
              </li>
            )
          }
          return (
            <li key={card.id} className="cb-card" data-selected data-inactive={!active || undefined}>
              <div className="cb-card-top">
                <CardImage src={links[card.id]?.image_url} name={card.name} size="sm" />
                <button type="button" className="cb-card-name" aria-pressed={true} onClick={() => onSelect(card.id)}>
                  {card.name}
                </button>
                {card.kind && <span className="cb-card-kind">{card.kind === 'check' ? '체크' : '신용'}</span>}
              </div>
              <p className="cb-card-status">
                {!r.terms ? '약관 미등록' : tierText(r)}
                {active && <> · 이번 달 혜택 <b>{won(r.total)}</b></>}
              </p>
              {!r.terms ? (
                <p className="cb-card-empty">약관을 등록하면 어디서 쓰면 좋은지 알려 드려요.</p>
              ) : (
                <>
                  <span className="cb-card-label">{active ? '여기서 쓰세요' : r.prior.amount === null ? '전월 실적을 입력하면 적용돼요' : '전월 실적 미달 · 이번 달은 혜택 없음'}</span>
                  <ul className="cb-card-uses">
                    {uses.slice(0, 4).map((u) => (
                      <li key={u.key} data-top={u.top || undefined}>
                        <span>{u.top && <><i aria-hidden="true">★ </i><span className="home-visually-hidden">가장 유리: </span></>}{u.where}</span>
                        <b>{u.rate}</b>
                        {u.note && <small>{u.note}</small>}
                      </li>
                    ))}
                    {uses.length > 4 && <li className="cb-card-more">외 {uses.length - 4}개 혜택</li>}
                  </ul>
                </>
              )}
              {active && (
                <div className="cb-card-foot">
                  <span>{left === null ? '혜택 한도 없음' : '남은 한도 ' + won(left)}</span>
                  {left !== null && r.cap! > 0n && (
                    <span className="cb-card-cap" aria-hidden="true"><i style={{ width: Number((left * 100n) / r.cap!) + '%' }} /></span>
                  )}
                </div>
              )}
              {current && r.terms && r.gap !== null && r.gap > 0n && (
                <small className="cb-card-next">{won(r.gap)} 더 쓰면 다음 달 {r.achieved + 2}구간</small>
              )}
              {alerts.filter((a) => a.card === card.id).map((a) => (
                <button key={a.text} type="button" className="cb-card-alert" onClick={() => onAlert(a)}>
                  {a.text.slice(card.name.length + 3)}
                </button>
              ))}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

export default function CardBenefits({ demo }: { demo: boolean }) {
  const params = useSearchParams()
  const date = seoulToday()
  const month = isBudgetMonth(params.get('month')) ? params.get('month')! : date.slice(0, 7)
  const tab: Tab = (tabs as readonly string[]).includes(params.get('tab') ?? '') ? (params.get('tab') as Tab) : '어디서 쓸까'
  const [result, set] = useState<{ month: string; data: BenefitWorkspace }>()
  const [error, fail] = useState('')
  const [refresh, bump] = useState(0)
  const [dialog, open] = useState<null | { kind: 'terms'; card: string; base: BenefitTerms | null; seed?: TermsSeed; seeded?: number } | { kind: 'preset'; card: string } | { kind: 'performance'; card: string }>(null)
  // Each card's CardGorilla link and image, from the card list (connected mode only).
  const [links, setLinks] = useState<Record<string, CardLink>>({})
  const [notice, notify] = useState('')
  const data = result?.month === month ? result.data : undefined
  const reload = useCallback(() => bump((n) => n + 1), [])
  const href = (updates: Record<string, string>) => {
    const q = new URLSearchParams(params.toString())
    q.set('month', month)
    if (demo) q.set('mode', 'demo')
    for (const [k, v] of Object.entries(updates)) {
      if (v) q.set(k, v)
      else q.delete(k)
    }
    return '/card-benefits?' + q
  }
  const navigate = (updates: Record<string, string>) => window.history.replaceState(null, '', href(updates))

  useEffect(() => {
    let live = true
    load(demo, month, date)
      .then((d) => {
        if (live) {
          set({ month, data: d })
          fail('')
        }
      })
      .catch((e) => live && fail(e.message))
    return () => {
      live = false
    }
  }, [demo, month, date, refresh])
  useEffect(() => {
    if (demo) return
    const controller = new AbortController()
    fetch('/api/payment-cards', { cache: 'no-store', signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { cards?: { id: string; gorilla_id?: number | null; image_url?: string | null }[] } | null) => {
        if (body?.cards) setLinks(Object.fromEntries(body.cards.map((c) => [c.id, { gorilla_id: c.gorilla_id ?? null, image_url: c.image_url ?? null }])))
      })
      .catch(() => {})
    return () => controller.abort()
  }, [demo, refresh])
  useEffect(() => {
    if (!demo) return
    window.addEventListener('storage', reload)
    return () => window.removeEventListener('storage', reload)
  }, [demo, reload])

  const name = useCallback((id: string) => data?.categories.find((c) => c.id === id)?.name ?? '미분류', [data])
  const view = useMemo(() => {
    if (!data) return null
    const book = benefitBook(data, date)
    const cards = data.cards.map((card) => ({ card, result: book.month(card.id, month) }))
    return {
      cards,
      guide: categoryGuide(data, month, date),
      life: lifecycle(data, month, date),
      checks: statementCheck(data, date),
    }
  }, [data, month, date])
  const selectedId = params.get('card') && data?.cards.some((c) => c.id === params.get('card')) ? params.get('card')! : view?.cards[0]?.card.id
  const selected = view?.cards.find((c) => c.card.id === selectedId)
  const total = view?.cards.reduce((v, c) => v + c.result.total, 0n) ?? 0n
  const capLeft = view?.cards.reduce((v, c) => (c.result.cap === null ? v : v + (c.result.cap - c.result.used > 0n ? c.result.cap - c.result.used : 0n)), 0n) ?? 0n
  const capped = view?.cards.filter((c) => c.result.cap !== null).length ?? 0
  const achieved = view?.cards.filter((c) => c.result.terms && c.result.achieved >= 0).length ?? 0
  const withTerms = view?.cards.filter((c) => c.result.terms).length ?? 0
  const estimable = view?.cards.filter((c) => c.result.terms && !(c.result.tier < 0 && c.result.prior.amount === null)).length ?? 0
  const nextFee = view?.life
    .filter((l) => l.fee && l.fee > 0n && l.feeMonth)
    .map((l) => ({ ...l, wait: (l.feeMonth! - Number(date.slice(5, 7)) + 12) % 12 }))
    .sort((a, b) => a.wait - b.wait)[0]
  const alerts = [
    ...(view?.cards
      .filter((c) => c.result.terms && c.result.gap !== null && c.result.gap > 0n && month === date.slice(0, 7))
      .map((c) => ({ card: c.card.id, tab: '혜택 현황', text: c.card.name + ' · 다음 달 ' + (c.result.achieved + 2) + '구간까지 ' + won(c.result.gap!) })) ?? []),
    ...(view?.cards
      .filter((c) => c.result.terms && c.result.prior.amount === null && c.result.tier < 0)
      .map((c) => ({ card: c.card.id, tab: '혜택 현황', text: c.card.name + ' · 전월 실적 입력 필요' })) ?? []),
    ...(view?.life.flatMap((l) => l.alerts.map((a) => ({ card: l.card.id, tab: a === '약관 미등록' || a.startsWith('약관') ? '약관 관리' : '연회비·점검', text: l.card.name + ' · ' + a }))) ?? []),
  ]
  const prior = monthOffset(month, -1)
  const override = (card: string) => data?.overrides.find((o) => o.card_id === card && o.month === prior) ?? null
  const latest = (card: string) =>
    data?.terms.filter((t) => t.card_id === card).sort((a, b) => b.effective_from.localeCompare(a.effective_from) || b.version - a.version)[0] ?? null

  // Cards without terms whose published conditions are already written out.
  const ready = data?.cards.filter((c) => !data.terms.some((t) => t.card_id === c.id) && presetFor(c)) ?? []
  const presetCard = dialog?.kind === 'preset' ? data?.cards.find((c) => c.id === dialog.card) : undefined

  async function done(message: string) {
    open(null)
    notify(message)
    reload()
  }

  return (
    <div className="iv-page cs-page cb-page">
      <header className="iv-header">
        <div>
          <small>
            {demo ? '브라우저 샘플' : '카드 혜택'} · {month} 이용월
          </small>
          <h1>카드 혜택</h1>
        </div>
        <div className="iv-tools">
          <label>
            이용월{' '}
            <input
              type="month"
              value={month}
              onChange={(e) => {
                if (isBudgetMonth(e.target.value)) navigate({ month: e.target.value })
              }}
            />
          </label>
          <Link className="button outline" href={'/card-statements' + (demo ? '?mode=demo' : '')}>
            명세서·납부
          </Link>
          <button onClick={() => open({ kind: 'terms', card: selectedId ?? '', base: null })} disabled={!data?.cards.length}>
            약관 등록
          </button>
        </div>
      </header>
      {error && (
        <p role="alert">
          {error} <button onClick={reload}>다시 조회</button>
        </p>
      )}
      {notice && (
        <p role="status" className="iv-notice">
          {notice}
        </p>
      )}
      {!data || !view ? (
        !error && <p role="status">카드 혜택을 불러오는 중입니다.</p>
      ) : !data.cards.length ? (
        <section className="iv-panel">
          <p>카드 혜택을 계산하려면 등록된 체크카드나 신용카드가 필요합니다.</p>
          <Link href={demo ? '/demo/accounts' : '/account-balances'}>{demo ? '계좌 설정 열기' : '카드 등록하기'}</Link>
        </section>
      ) : (
        <>
          {tab !== '월간 보고서' && tab !== '어디서 쓸까' && (
            <section className="iv-summary">
              <div>
                <span>이번 달 예상 혜택</span>
                <strong>{estimable ? won(total) : '산정 불가'}</strong>
                <small>{estimable ? `산정 가능한 ${estimable}/${data.cards.length}장 기준 · 원장에 반영하지 않음` : '약관 또는 전월 실적을 확인해 주세요'}</small>
              </div>
              <div>
                <span>남은 월 혜택 한도</span>
                <b>{!estimable ? '산정 불가' : capped ? won(capLeft) : '제한 없음'}</b>
                <small>한도 있는 카드 {capped}장 합계</small>
              </div>
              <div>
                <span>다음 달 실적 달성</span>
                <b>
                  {achieved} / {withTerms}장
                </b>
                <small>이번 달 이용 실적 기준</small>
              </div>
              <div>
                <span>다음 연회비</span>
                <b>{nextFee ? nextFee.feeMonth + '월 ' + won(nextFee.fee!) : '—'}</b>
                <small>{nextFee ? nextFee.card.name : '연회비 정보 없음'}</small>
              </div>
            </section>
          )}
          {tab !== '월간 보고서' && tab !== '약관 관리' && ready.length > 0 && (
            <div className="cb-setup" role="status">
              <div><strong>약관이 없는 카드 중 {ready.length}장은 정리해 둔 내용이 있어요</strong>
                <p>확인하고 저장하면 바로 혜택을 계산해요.</p></div>
              <div className="cb-ready">
                {ready.map((c) => <button key={c.id} type="button" className="outline" onClick={() => open({ kind: 'preset', card: c.id })}>{c.name} 확인</button>)}
              </div>
            </div>
          )}
          {tab !== '월간 보고서' && <TabNav tab={tab} go={(t) => navigate({ tab: t })} />}
          {tab === '월간 보고서' && (
            <MonthlyReport demo={demo} data={data} date={date} reportMonth={params.get('report')} tabs={<TabNav tab={tab} go={(t) => navigate({ tab: t })} />}
              onMonth={(m) => navigate({ report: m })} notify={notify} />
          )}

          {tab === '어디서 쓸까' && (
            <Places data={data} guide={view.guide} month={month} date={date} links={links} onTerms={() => navigate({ tab: '약관 관리' })} />
          )}

          {tab === '혜택 현황' && (
            <div className="cs-grid cb-split">
              <Wallet cards={view.cards} guide={view.guide} name={name} selectedId={selectedId} month={month} current={month === date.slice(0, 7)} links={links}
                alerts={alerts.filter((a) => a.tab !== '혜택 현황')} onSelect={(card) => navigate({ card })} onAlert={(a) => navigate({ tab: a.tab, card: a.card })} />
              {selected && (
                <aside className="iv-panel cb-detail">
                  <div className="cb-detail-main">
                    <small>
                      {month} · {selected.result.terms ? '약관 버전 ' + selected.result.terms.version : '약관 없음'}
                    </small>
                    <h2>{selected.card.name}</h2>
                    <strong className="iv-valuation">{!selected.result.terms ? '산정 불가' : selected.result.tier < 0 && selected.result.prior.amount === null ? '산정 보류' : won(selected.result.total)}</strong>
                    <dl className="iv-metrics">
                      {[
                        ['전월 실적', selected.result.prior.amount === null ? '확인 필요' : won(selected.result.prior.amount)],
                        ['실적 근거', basisText(selected.result.prior)],
                        ['적용 구간', tierText(selected.result)],
                        ['월 통합 한도', selected.result.cap === null ? '제한 없음' : won(selected.result.cap)],
                        ['사용한 한도', won(selected.result.used)],
                        ['혜택 규칙', selected.result.terms ? selected.result.terms.rules.length + '개' : '—'],
                      ].map(([k, v]) => (
                        <div key={k}>
                          <dt>{k}</dt>
                          <dd>{v}</dd>
                        </div>
                      ))}
                    </dl>
                    {selected.result.terms && <><h3>이번 달 실적</h3><Progress result={selected.result} /></>}
                    <div className="iv-tools">
                      <button className="outline" onClick={() => open({ kind: 'performance', card: selected.card.id })}>
                        {prior} 카드사 실적 입력
                      </button>
                      <button
                        className="outline"
                        onClick={() => open({ kind: 'terms', card: selected.card.id, base: latest(selected.card.id) })}
                      >
                        {latest(selected.card.id) ? '약관 새 버전' : '약관 등록'}
                      </button>
                    </div>
                  </div>
                  <section className="cb-detail-lines" aria-labelledby="cb-lines-title">
                    <h3 id="cb-lines-title">결제별 혜택</h3>
                    {selected.result.lines.length ? (
                      <div className="cs-scroll">
                        <table>
                          <thead>
                            <tr>
                              <th>거래일 / 가맹점</th>
                              <th>금액</th>
                              <th>혜택</th>
                            </tr>
                          </thead>
                          <tbody>
                            {selected.result.lines.map((e, i) => (
                              <tr key={e.line.tx + i}>
                                <td>
                                  <Link
                                    href={
                                      '/transactions?tab=history&id=' +
                                      encodeURIComponent(e.line.tx) +
                                      '&month=' +
                                      e.line.date.slice(0, 7) +
                                      (demo ? '&mode=demo' : '')
                                    }
                                  >
                                    {e.line.merchant}
                                  </Link>
                                  <small>
                                    {e.line.date} · {e.line.category_id ? name(e.line.category_id) : '미분류'}
                                    {e.line.installment && ' · 할부'}
                                    {e.line.overseas && ' · 해외'}
                                  </small>
                                  {BigInt(e.line.amount) > 0n && (
                                    <button
                                      type="button"
                                      className="cb-mark"
                                      aria-pressed={!!e.line.overseas}
                                      onClick={() =>
                                        setOverseas(demo, e.line.tx, !e.line.overseas)
                                          .then(() => done(e.line.merchant + (e.line.overseas ? ' 해외 결제 표시를 해제했습니다.' : '을 해외 결제로 표시했습니다.')))
                                          .catch((err) => fail(err.message))
                                      }
                                    >
                                      {e.line.overseas ? '해외 표시 해제' : '해외 결제로 표시'}
                                    </button>
                                  )}
                                </td>
                                <td>{won(e.line.amount)}</td>
                                <td>
                                  {e.reason === 'no_terms' ? '—' : won(e.benefit)}
                                  <small>
                                    {e.reason === 'eligible' ? e.rule + ' ' + e.how + (e.capped ? ' · 한도 적용' : '') : (e.rule ? e.rule + ' · ' : '') + reasonText[e.reason]}
                                  </small>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <p>{month} 확정된 카드 결제가 없습니다.</p>
                    )}
                    <small>
                      혜택은 확정 원장과 입력한 약관으로 계산한 추정치입니다. 실제 혜택은 카드사 명세서의 청구 할인으로 확인하세요.
                    </small>
                  </section>
                </aside>
              )}
            </div>
          )}

          {tab === '약관 관리' && (
            <section className="iv-panel">
              <h2>카드별 약관 버전</h2>
              <p>약관은 버전으로 보관하며 수정하지 않습니다. 조건이 바뀌면 적용 시작일을 정해 새 버전을 저장하세요.</p>
              {data.cards.map((card) => {
                const versions = data.terms.filter((t) => t.card_id === card.id).sort((a, b) => b.version - a.version)
                const active = termsAt(data.terms, card.id, month === date.slice(0, 7) ? date : month + '-01')
                const preset = presetFor(card)
                const shown = active ?? versions[0]
                return (
                  <article key={card.id} className="cb-terms">
                    <div className="iv-header">
                      <h3>{card.name}{preset && <small className="cb-official"><a href={preset.url} target="_blank" rel="noopener noreferrer">상품 안내 ↗</a></small>}</h3>
                      <div className="cb-ready">
                        {preset && !versions.length && <button onClick={() => open({ kind: 'preset', card: card.id })}>정리해 둔 내용 확인</button>}
                        <button className="outline" onClick={() => open({ kind: 'terms', card: card.id, base: versions[0] ?? null })}>
                          {versions.length ? '새 버전 작성' : preset ? '직접 등록' : '약관 등록'}
                        </button>
                      </div>
                    </div>
                    {shown ? (
                      <>
                        <p className="cb-version">
                          v{shown.version} · {shown.effective_from}부터{shown.effective_until ? ' ' + shown.effective_until + '까지' : ''}{shown === active ? ' 적용 중' : ''} · {shown.source}
                          {' · 연회비 '}{shown.annual_fee === null ? '미입력' : won(shown.annual_fee)}{shown.fee_month ? ' (' + shown.fee_month + '월 청구)' : ''}
                          {shown.excluded.length > 0 && ' · 제외 업종 ' + shown.excluded.map(name).join(', ')}
                        </p>
                        <TermsSummary tiers={shown.tiers} rules={shown.rules} notes={shown.notes} name={name} />
                        {versions.length > 1 && (
                          <details className="cb-notes">
                            <summary>다른 버전 {versions.length - 1}개</summary>
                            {versions.filter((t) => t !== shown).map((t) => (
                              <details key={t.version} className="cb-notes">
                                <summary>v{t.version} · {t.effective_from} ~ {t.effective_until ?? ''} · {t.source}</summary>
                                <TermsSummary tiers={t.tiers} rules={t.rules} notes={t.notes} name={name} />
                              </details>
                            ))}
                          </details>
                        )}
                      </>
                    ) : (
                      <p>등록한 약관이 없습니다.</p>
                    )}
                  </article>
                )
              })}
            </section>
          )}

          {tab === '연회비·점검' && (
            <div className="cs-grid">
              <section className="iv-panel">
                <h2>연회비 대비 혜택</h2>
                <p>최근 12개월 혜택은 카드사 명세서에서 확인한 혜택이 있으면 그 합계를, 없으면 원장 추정치를 사용합니다.</p>
                <div className="cs-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>카드</th>
                        <th>연회비</th>
                        <th>최근 12개월 혜택</th>
                        <th>연회비 대비</th>
                        <th>점검 항목</th>
                      </tr>
                    </thead>
                    <tbody>
                      {view.life.map((l) => (
                        <tr key={l.card.id}>
                          <td>{l.card.name}</td>
                          <td>
                            {l.fee === null ? '미입력' : won(l.fee)}
                            {l.feeMonth && <small>{l.feeMonth}월 청구</small>}
                          </td>
                          <td>
                            {l.confirmed || l.terms ? won(l.value) : '산정 불가'}
                            <small>
                              {l.confirmed || l.terms ? l.basis : '약관 미등록'}
                              {l.confirmed ? ' ' + l.confirmed + '건' + (l.terms ? ' · 원장 추정 ' + won(l.estimated) : '') : ''}
                            </small>
                          </td>
                          <td>{(l.confirmed || l.terms) && l.fee && l.fee > 0n ? (l.value >= l.fee ? '+' : '−') + won(l.value >= l.fee ? l.value - l.fee : l.fee - l.value) : '—'}</td>
                          <td>{l.alerts.length ? l.alerts.join(' · ') : '이상 없음'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <small>연회비 대비 혜택이 낮아도 카드 해지·발급은 직접 판단하세요. 이 화면은 보유 카드의 이용 현황만 보여줍니다.</small>
              </section>
              <section className="iv-panel">
                <h2>예상 혜택과 명세서 비교</h2>
                {view.checks.length ? (
                  <div className="cs-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>납부월 / 카드</th>
                          <th>이용 기간</th>
                          <th>원장 추정</th>
                          <th>명세서 확인</th>
                          <th>차이</th>
                        </tr>
                      </thead>
                      <tbody>
                        {view.checks.map((c) => (
                          <tr key={c.statement.id}>
                            <td>
                              <Link href={'/card-statements/' + encodeURIComponent(c.statement.id) + (demo ? '?mode=demo' : '')}>{c.statement.month}</Link>
                              <small>{data.cards.find((x) => x.id === c.statement.card_id)?.name ?? '카드'}</small>
                            </td>
                            <td>
                              {c.statement.start} ~ {c.statement.end}
                            </td>
                            <td>{termsAt(data.terms, c.statement.card_id, c.statement.end ?? c.statement.month + '-01') ? won(c.estimate) : '산정 불가'}</td>
                            <td>{c.actual === null ? '미입력' : won(c.actual)}</td>
                            <td>{c.actual === null || !termsAt(data.terms, c.statement.card_id, c.statement.end ?? c.statement.month + '-01') ? '—' : c.actual === c.estimate ? '일치' : won(c.actual - c.estimate)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p>이용 기간이 등록된 확정 명세서가 없습니다. 카드 명세서·납부에서 청구 할인을 포함해 등록하면 비교할 수 있습니다.</p>
                )}
              </section>
            </div>
          )}
        </>
      )}
      {dialog?.kind === 'terms' && data && (
        <Modal title={dialog.base ? '약관 새 버전' : '약관 등록'} close={() => open(null)}>
          {!demo && dialog.card && (
            <details className="gb-wrap" open={!dialog.base && !dialog.seed}>
              <summary>카드고릴라에서 혜택 가져오기</summary>
              <GorillaBenefits
                card={data.cards.find((c) => c.id === dialog.card) ?? { id: dialog.card, name: '' }}
                link={links[dialog.card] ?? null}
                categories={data.categories}
                today={date}
                onApply={(seed) => open({ ...dialog, seed, seeded: (dialog.seeded ?? 0) + 1 })}
                onLinked={(link) => setLinks((m) => ({ ...m, [dialog.card]: link }))}
              />
            </details>
          )}
          <TermsEditor
            key={dialog.seeded ?? 0}
            data={data}
            card={dialog.card}
            base={dialog.base}
            seed={dialog.seed}
            today={date}
            onSave={async (terms) => {
              const version = await saveTerms(demo, terms, date)
              await done((data.cards.find((c) => c.id === terms.card_id)?.name ?? '카드') + ' 약관 새 버전(v' + version + ')을 저장했습니다.')
            }}
          />
        </Modal>
      )}
      {dialog?.kind === 'preset' && data && presetCard && presetFor(presetCard) && (
        <Modal title={presetCard.name + ' 약관 확인'} close={() => open(null)}>
          <PresetReview
            card={presetCard}
            preset={presetFor(presetCard)!}
            data={data}
            today={date}
            onEdit={(seed) => open({ kind: 'terms', card: presetCard.id, base: null, seed, seeded: 1 })}
            onSave={async (terms) => {
              const version = await saveTerms(demo, terms, date)
              await done(presetCard.name + ' 약관 새 버전(v' + version + ')을 저장했습니다.')
            }}
          />
        </Modal>
      )}
      {dialog?.kind === 'performance' && data && (
        <Modal title={(data.cards.find((c) => c.id === dialog.card)?.name ?? '카드') + ' ' + prior + ' 실적'} close={() => open(null)}>
          <PerformanceForm
            card={dialog.card}
            month={prior}
            current={override(dialog.card)}
            onSave={async (amount, source) => {
              await savePerformance(demo, dialog.card, prior, amount, source, date)
              await done(amount === null ? '카드사 실적 입력값을 삭제했습니다.' : prior + ' 카드사 인정 실적을 저장했습니다.')
            }}
          />
        </Modal>
      )}
    </div>
  )
}
