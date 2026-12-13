'use client'
import { useEffect, useMemo, useState } from 'react'
import { benefitText, won, type BenefitRule, type BenefitTier, type BenefitWorkspace } from '@/lib/card-benefits'
import { draftRow, draftTiers, ruleFromRow, uniqueLabels, type DraftRow, type GorillaDetail } from '@/lib/card-gorilla'
import CardImage from '../card-image'
import GorillaFinder, { gorillaDetail, gorillaFailed, gorillaPage, linkGorilla } from '../gorilla-finder'

export type TermsSeed = { source: string; annual_fee: string | null; tiers: BenefitTier[]; rules: BenefitRule[]; notes: string[] }
export type CardLink = { gorilla_id: number | null; image_url: string | null }
const everywhere = '*'

function ruleText(r: DraftRow, tiers: BenefitTier[]) {
  if (r.problem) return r.problem
  const rule = ruleFromRow(r, [], tiers)
  const caps = rule.tier_caps
    ? '월 ' + rule.tier_caps.map((c) => (c ? won(c).replace('원', '') : '무제한')).join('·') + '원'
    : rule.cap ? '월 ' + won(rule.cap) : ''
  return [
    benefitText(rule.rate_bps, rule.flat),
    BigInt(rule.min_purchase) > 0n && '건당 ' + won(rule.min_purchase) + ' 이상',
    caps,
    rule.exclude_installment && '할부 제외',
    rule.exclude_overseas && '해외 제외',
  ].filter(Boolean).join(' · ')
}

/** CardGorilla's benefits for one card, each matched to one of the user's categories, turned into a terms draft. */
export default function GorillaBenefits({ card, link, categories, today, onApply, onLinked }: {
  card: { id: string; name: string; kind?: 'check' | 'credit' }
  link: CardLink | null
  categories: BenefitWorkspace['categories']
  today: string
  onApply: (seed: TermsSeed) => void
  onLinked: (link: CardLink) => void
}) {
  const [detail, setDetail] = useState<GorillaDetail | null>(null)
  const [finding, setFinding] = useState(!link?.gorilla_id)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [choice, setChoice] = useState<Record<string, { on: boolean; category: string }>>({})
  const [linking, setLinking] = useState(false)

  async function open(id: number, fresh = false) {
    setLoading(true)
    setError('')
    try {
      const d = await gorillaDetail(id, fresh)
      if (d.id !== detail?.id) setChoice({})
      setDetail(d)
      setFinding(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : gorillaFailed)
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read the linked card once when the panel opens
    if (link?.gorilla_id) void open(link.gorilla_id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const rows = useMemo(() => (detail ? detail.benefits.map((b, i) => draftRow(b, i, categories)) : []), [detail, categories])
  const tiers = useMemo(() => (detail ? draftTiers(detail, rows) : []), [detail, rows])
  const picked = (r: DraftRow) =>
    choice[r.key] ?? { on: !r.problem && (r.everywhere || r.suggestions.length > 0), category: r.everywhere ? everywhere : (r.suggestions[0] ?? '') }
  const set = (r: DraftRow, p: Partial<{ on: boolean; category: string }>) => setChoice((c) => ({ ...c, [r.key]: { ...picked(r), ...p } }))

  function apply() {
    if (!detail) return
    const on = rows.filter((r) => !r.problem && picked(r).on)
    const missing = on.filter((r) => !picked(r).category)
    if (missing.length) return setError('업종을 고르지 않은 혜택이 있어요: ' + missing.map((r) => r.title).join(', '))
    if (on.length > 10) return setError('규칙은 10개까지예요. 넣을 혜택을 ' + (on.length - 10) + '개 줄여 주세요.')
    if (!on.length) return setError('넣을 혜택을 하나 이상 골라 주세요.')
    const rules = uniqueLabels(on.map((r) => ruleFromRow(r, picked(r).category === everywhere ? [] : [picked(r).category], tiers)))
    const notes = rows.filter((r) => r.problem || !picked(r).on).map((r) => r.title + ': ' + r.text)
    const shared = new Set(on.filter((r) => r.tier_caps).map((r) => JSON.stringify([...r.tier_caps!])))
    if (shared.size < on.filter((r) => r.tier_caps).length) notes.unshift('같은 구간 한도를 쓰는 혜택이 여럿이에요. 한도를 함께 쓰는 혜택이면 월 통합 한도로 옮겨 주세요.')
    onApply({
      source: ('카드고릴라 ' + detail.name + ' (#' + detail.id + ', ' + today + ' 확인)').slice(0, 200),
      annual_fee: detail.annual_fee,
      tiers,
      rules,
      notes,
    })
  }

  async function connect() {
    if (!detail) return
    setLinking(true)
    setError('')
    try {
      const saved = await linkGorilla(card.id, detail)
      onLinked({ gorilla_id: saved.gorilla_id, image_url: saved.image_url })
    } catch (e) {
      setError(e instanceof Error ? e.message : gorillaFailed)
    } finally {
      setLinking(false)
    }
  }

  return (
    <section className="gb" aria-label="카드고릴라에서 혜택 가져오기">
      {finding ? (
        <>
          <p className="gb-lead">카드고릴라에서 같은 카드를 찾아 고르면, 혜택을 아래 약관에 미리 채워 드려요. 저장하기 전에 확인하고 고칠 수 있어요.</p>
          <GorillaFinder initialQuery={card.name} kind={card.kind ?? null} picked={detail?.id} busy={loading} onPick={(c) => void open(c.id)} />
        </>
      ) : detail ? (
        <>
          <div className="gb-head">
            <CardImage src={detail.image_url} name={detail.name} size="md" />
            <div>
              <b>{detail.name}</b>
              <small>
                {detail.issuer} · 전월 실적 {detail.prior_month && detail.prior_month !== '0' ? won(detail.prior_month) + ' 이상' : '없음'} · 연회비{' '}
                {detail.annual_fee ? won(detail.annual_fee) : '확인 필요'}
              </small>
              <a href={gorillaPage(detail.id)} target="_blank" rel="noreferrer noopener">카드고릴라에서 보기</a>
            </div>
            <div className="gb-actions">
              {link?.gorilla_id !== detail.id && (
                <button type="button" className="outline" disabled={linking} onClick={() => void connect()}>
                  {linking ? '연결 중' : '이 카드로 연결'}
                </button>
              )}
              <button type="button" className="outline" disabled={loading} onClick={() => void open(detail.id, true)}>다시 불러오기</button>
              <button type="button" className="outline" onClick={() => setFinding(true)}>다른 카드 찾기</button>
            </div>
          </div>
          <div className="gb-table">
            <table>
              <thead>
                <tr><th>넣기</th><th>카드고릴라 혜택</th><th>바꾼 규칙</th><th>내 업종</th></tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const p = picked(r)
                  return (
                    <tr key={r.key} data-off={!!r.problem || !p.on || undefined}>
                      <td><input type="checkbox" aria-label={r.title + ' 넣기'} disabled={!!r.problem} checked={!r.problem && p.on} onChange={(e) => set(r, { on: e.target.checked })} /></td>
                      <td>
                        <b>{r.title}</b>
                        <span>{r.text}</span>
                        {r.hint && <small className="gb-hint">{r.hint}</small>}
                      </td>
                      <td>{ruleText(r, tiers)}</td>
                      <td>
                        {r.problem ? <small>메모로 남겨요</small> : (
                          <select aria-label={r.title + ' 업종'} value={p.category} onChange={(e) => set(r, { category: e.target.value, on: true })}>
                            <option value="">업종 고르기</option>
                            <option value={everywhere}>전 가맹점</option>
                            {r.suggestions.length > 0 && (
                              <optgroup label="비슷한 업종">
                                {r.suggestions.map((id) => <option key={id} value={id}>{categories.find((c) => c.id === id)?.name}</option>)}
                              </optgroup>
                            )}
                            <optgroup label="모든 업종">
                              {categories.filter((c) => !r.suggestions.includes(c.id)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                            </optgroup>
                          </select>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <div className="gb-foot">
            <small>
              전월 실적 구간: {tiers.map((t) => won(t.min_prior)).join(' / ')} · 혜택을 고른 뒤 아래 약관에서 한도와 조건을 다시 확인해 주세요.
            </small>
            <button type="button" onClick={apply}>약관 초안 채우기</button>
          </div>
        </>
      ) : (
        loading ? <p role="status">카드고릴라에서 카드 정보를 읽는 중이에요.</p> : (
          <button type="button" className="outline" onClick={() => setFinding(true)}>카드 다시 찾기</button>
        )
      )}
      {error && <p role="alert" className="gf-message">{error}</p>}
    </section>
  )
}
