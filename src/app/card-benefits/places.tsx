'use client'
import { useMemo, useState } from 'react'
import {
  placeGuide, placeText, reasonText, recommend, won,
  type BenefitWorkspace, type Place, type Recommendation, type categoryGuide,
} from '@/lib/card-benefits'
import CardImage from '../card-image'
import MoneyInput from '../money-input'
import type { CardLink } from './gorilla-draft'

type Guide = ReturnType<typeof categoryGuide>

function PlaceRow({ place, links, off }: { place: Place; links: Record<string, CardLink>; off?: boolean }) {
  const t = placeText(place)
  const { card } = place.pick
  return (
    <li className="cb-place" data-off={off || undefined}>
      <div className="cb-place-where">
        <b>{t.title}</b>
        {t.names && <small>{t.names}</small>}
      </div>
      <div className="cb-place-card">
        {links[card.id]?.image_url && <CardImage src={links[card.id].image_url} name={card.name} size="xs" />}
        <span>{card.name}</span>
      </div>
      <div className="cb-place-gain">
        <b>{t.how}</b>
        <small>{[t.condition, t.left].filter(Boolean).join(' · ')}</small>
      </div>
    </li>
  )
}

function explain(r: Recommendation) {
  if (r.reason === 'eligible')
    return r.rule + ' · ' + r.how + (r.times ? ' · ' + r.times.per + ' ' + r.times.of + '번 중 ' + r.times.left + '번 남음' : '') + (r.remaining !== null ? ' · 결제 후 한도 ' + won(r.remaining - r.benefit) : '')
  if (r.reason === 'min_purchase' && r.pays) return r.rule + ' · ' + won(r.pays.min_purchase) + ' 이상 결제해야 해요'
  if (r.reason === 'count' && r.times) return r.rule + ' · ' + r.times.per + ' ' + r.times.of + '번을 다 썼어요'
  return (r.rule ? r.rule + ' · ' : '') + reasonText[r.reason]
}

// First tab of the card benefits screen: which card to use where, and a check for one payment.
export default function Places({ data, guide, month, date, links, onTerms }: {
  data: BenefitWorkspace
  guide: Guide
  month: string
  date: string
  links: Record<string, CardLink>
  onTerms: () => void
}) {
  const [by, setBy] = useState<'place' | 'category'>('place')
  const [query, setQuery] = useState({ merchant: '', category: '', amount: '', date, installment: false, overseas: false })
  const [asked, ask] = useState<typeof query | null>(null)
  const places = useMemo(() => placeGuide(data, date), [data, date])
  const picks = useMemo(
    () =>
      asked && /^[1-9]\d{0,11}$/.test(asked.amount)
        ? recommend(data, {
            category_id: asked.category || null, merchant: asked.merchant, amount: BigInt(asked.amount), date: asked.date,
            installment: asked.installment, overseas: asked.overseas,
          }, date)
        : null,
    [data, asked, date],
  )
  const set = (p: Partial<typeof query>) => setQuery((q) => ({ ...q, ...p }))
  // Places without a visit fold away, unless nothing was visited yet.
  const visited = places.places.filter((p) => p.visits > 0)
  const main = visited.length ? visited : places.places
  const others = visited.length ? places.places.filter((p) => !p.visits) : []
  const priced = picks?.some((p) => p.reason !== 'no_terms' && p.reason !== 'unknown_performance')

  return (
    <div className="cs-grid cb-where">
      <section className="iv-panel" aria-labelledby="cb-where-title">
        <div className="cb-where-head">
          <h2 id="cb-where-title">어디서 어떤 카드를 쓸까요?</h2>
          <div className="cb-switch" role="group" aria-label="보는 방법">
            <button type="button" aria-pressed={by === 'place'} onClick={() => setBy('place')}>가게별</button>
            <button type="button" aria-pressed={by === 'category'} onClick={() => setBy('category')}>업종별 월 지출</button>
          </div>
        </div>
        {by === 'place' ? (
          places.places.length || places.rest || places.waiting.length ? (
            <>
              <p className="cb-lead">자주 가는 곳부터, 오늘 쓰면 혜택이 가장 큰 카드예요. 이번 달에 이미 쓴 횟수와 한도를 뺐어요.</p>
              <ul className="cb-places">
                {main.map((p) => <PlaceRow key={p.pick.card.id + p.pick.rule} place={p} links={links} />)}
                {places.rest && (
                  <PlaceRow place={{ names: ['그 밖의 모든 곳'], visits: 0, pick: { ...places.rest, pays: null } }} links={links} />
                )}
              </ul>
              {others.length > 0 && (
                <details className="cb-waiting">
                  <summary>최근 3개월 동안 안 간 곳의 혜택 {others.length}개</summary>
                  <ul className="cb-places">
                    {others.map((p) => <PlaceRow key={p.pick.card.id + p.pick.rule} place={p} links={links} />)}
                  </ul>
                </details>
              )}
              {places.waiting.length > 0 && (
                <details className="cb-waiting" open={!places.places.length}>
                  <summary>지금은 받을 수 없는 혜택 {places.waiting.length}개</summary>
                  <ul className="cb-places">
                    {places.waiting.map((p) => <PlaceRow key={p.pick.card.id + p.pick.rule + p.pick.reason} place={p} links={links} off />)}
                  </ul>
                </details>
              )}
            </>
          ) : (
            <div className="cb-card-empty">
              <p>카드 약관을 등록하면 가게마다 어떤 카드가 좋은지 알려 드려요.</p>
              <button type="button" onClick={onTerms}>약관 등록하러 가기</button>
            </div>
          )
        ) : (
          <>
            <p className="cb-lead">
              {guide[0]?.months ? '최근 ' + guide[0].months + '개월 평균 지출' : month + ' 지출'}을 한 카드로 모두 결제했을 때의 월 예상 혜택이에요. 가게 이름으로 정해지는 혜택은 빠져 있어요.
            </p>
            {guide.length ? (
              <div className="cs-scroll">
                <table>
                  <thead><tr><th>업종 / 월 지출</th><th>추천 카드</th><th>예상 월 혜택</th></tr></thead>
                  <tbody>
                    {guide.map((g) => (
                      <tr key={g.category.id}>
                        <td>{g.category.name}<small>{won(g.average)}</small></td>
                        <td>
                          {g.best ? g.best.card.name : '해당 카드 없음'}
                          {g.best && <small>{g.best.how + (g.options.length > 1 ? ' · 대안 ' + g.options[1].card.name : '')}</small>}
                        </td>
                        <td>{g.best ? won(g.best.estimate) : '—'}{g.best?.capped && <small>한도 적용</small>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p>분석할 확정 지출이 없습니다.</p>
            )}
            <button
              type="button"
              className="outline"
              onClick={() =>
                window.dispatchEvent(new CustomEvent('finance-assistant:open', {
                  detail: month + ' 보유 카드 혜택 비교. ' +
                    guide.slice(0, 3).map((g) => g.category.name + ' 월 ' + won(g.average) + ' → ' + (g.best ? g.best.card.name + ' ' + g.best.how : '혜택 카드 없음')).join(', ') +
                    '. 보유 카드 안에서 결제 배분을 설명해 주세요.',
                }))
              }
            >
              AI에게 결제 배분 질문하기
            </button>
          </>
        )}
      </section>

      <section className="iv-panel" aria-labelledby="cb-ask-title">
        <h2 id="cb-ask-title">이 결제는 어떤 카드로?</h2>
        <form className="cs-fields cb-ask" onSubmit={(e) => { e.preventDefault(); ask({ ...query }) }}>
          <label>
            가게 이름
            <input value={query.merchant} maxLength={60} placeholder="예: 스타벅스" onChange={(e) => set({ merchant: e.target.value })} />
          </label>
          <label>
            업종
            <select value={query.category} onChange={(e) => set({ category: e.target.value })}>
              <option value="">고르지 않음</option>
              {data.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label>
            결제 금액 (원)
            <MoneyInput required pattern="[1-9][0-9]{0,11}" value={query.amount} onChange={(e) => set({ amount: e.target.value.trim() })} />
          </label>
          <label>
            결제 예정일
            <input type="date" required value={query.date} onChange={(e) => set({ date: e.target.value })} />
          </label>
          <div className="cb-checks">
            <label><input type="checkbox" checked={query.installment} onChange={(e) => set({ installment: e.target.checked })} /> 할부 결제</label>
            <label><input type="checkbox" checked={query.overseas} onChange={(e) => set({ overseas: e.target.checked })} /> 해외 결제</label>
          </div>
          <button type="submit">보유 카드 비교</button>
        </form>
        {picks && !priced ? (
          <div className="cb-setup">
            <p>비교할 카드에 등록된 약관이 없습니다.</p>
            <button type="button" onClick={onTerms}>약관 등록하기</button>
          </div>
        ) : picks && (
          <ol className="cb-picks" aria-label="카드 추천 결과">
            {picks.map((p, i) => (
              <li key={p.card.id} className={i === 0 && p.benefit > 0n ? 'best' : undefined}>
                <div>
                  <b>{p.card.name}</b>
                  <small>{explain(p)}</small>
                  {p.counts && p.gap !== null && <small>{p.gap > 0n ? '결제 후 다음 달 구간까지 ' + won(p.gap) : '결제 후 다음 달 구간 달성'}</small>}
                  {!p.counts && p.terms && <small>전월 실적에 포함되지 않음</small>}
                </div>
                <strong>{p.reason === 'no_terms' || p.reason === 'unknown_performance' ? '산정 보류' : won(p.benefit)}</strong>
              </li>
            ))}
          </ol>
        )}
        {picks && priced && picks.every((p) => p.benefit === 0n) && <p>이 결제에 받을 수 있는 혜택이 없습니다.</p>}
        <small>보유 카드 안에서만 비교하며 카드 발급·해지는 제안하지 않습니다.</small>
      </section>
    </div>
  )
}
