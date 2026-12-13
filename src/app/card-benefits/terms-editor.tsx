'use client'
import { useRef, useState, type FormEvent } from 'react'
import { validateTerms, type BenefitRule, type BenefitTerms, type BenefitTier, type BenefitWorkspace } from '@/lib/card-benefits'
import type { TermsInput } from './data'
import MoneyInput from '../money-input'
import type { TermsSeed } from './gorilla-draft'

type Draft = Omit<TermsInput, 'request_id'>
const emptyRule = (): BenefitRule => ({ label: '', category_ids: [], rate_bps: 100, min_purchase: '0', cap: null })
const percent = (bps: number) => String(bps / 100)
const toBps = (v: string) => Math.round(Number(v) * 100)
const optional = (v: string) => (v.trim() === '' ? null : v.trim())

function CategoryChoice({
  label,
  value,
  categories,
  onChange,
  empty,
}: {
  label: string
  value: string[]
  categories: BenefitWorkspace['categories']
  onChange: (ids: string[]) => void
  empty: string
}) {
  const names = categories.filter((c) => value.includes(c.id)).map((c) => c.name)
  return (
    <details className="cb-choice">
      <summary aria-label={label}>{names.length ? names.join(', ') : empty}</summary>
      <fieldset>
        <legend>{label}</legend>
        {categories.map((c) => (
          <label key={c.id}>
            <input
              type="checkbox"
              checked={value.includes(c.id)}
              onChange={(e) => onChange(e.target.checked ? [...value, c.id] : value.filter((id) => id !== c.id))}
            />
            {c.name}
          </label>
        ))}
      </fieldset>
    </details>
  )
}

export function TermsEditor({
  data,
  card,
  base,
  today,
  onSave,
  intro,
  submitLabel = '약관 버전 저장',
  seed,
}: {
  data: BenefitWorkspace
  card: string
  base: BenefitTerms | null
  today: string
  onSave: (terms: TermsInput) => Promise<void>
  intro?: string
  submitLabel?: string
  /** A draft from CardGorilla: fills source, fee, tiers and rules; the rest stays as the base had it. */
  seed?: TermsSeed | null
}) {
  const [draft, set] = useState<Draft>(() => ({
    card_id: card || data.cards[0]?.id || '',
    effective_from: base && base.effective_from > today ? base.effective_from : today,
    effective_until: base?.effective_until ?? null,
    source: seed?.source ?? base?.source ?? '',
    annual_fee: seed ? seed.annual_fee : (base?.annual_fee ?? null),
    fee_month: base?.fee_month ?? null,
    excluded: base?.excluded ?? [],
    tiers: seed?.tiers ?? base?.tiers ?? [{ min_prior: '0', cap: null }],
    rules: seed?.rules ?? base?.rules ?? [emptyRule()],
  }))
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef<{ key: string; id: string } | null>(null)
  const patch = (p: Partial<Draft>) => set((d) => ({ ...d, ...p }))
  const tier = (i: number, p: Partial<BenefitTier>) => patch({ tiers: draft.tiers.map((t, j) => (j === i ? { ...t, ...p } : t)) })
  const rule = (i: number, p: Partial<BenefitRule>) => patch({ rules: draft.rules.map((r, j) => (j === i ? { ...r, ...p } : r)) })

  async function submit(e: FormEvent) {
    e.preventDefault()
    const clean: Draft = { ...draft, source: draft.source.trim(), rules: draft.rules.map((r) => ({ ...r, label: r.label.trim() })) }
    const message = validateTerms(clean, new Set(data.categories.map((c) => c.id)))
    if (message) return fail(message)
    const key = JSON.stringify(clean)
    if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() }
    setBusy(true)
    fail('')
    try {
      await onSave({ ...clean, request_id: request.current.id })
    } catch (err) {
      fail(err instanceof Error ? err.message : '약관을 저장하지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="cb-editor" onSubmit={submit}>
      <p>
        {intro ?? (base ? '버전 ' + base.version + '을 바탕으로 새 버전을 만듭니다. 저장한 버전은 수정되지 않습니다.' : '카드사 상품설명서의 혜택 조건을 입력하세요.')}
      </p>
      {seed && (
        <div className="cb-seed" role="note">
          <b>카드고릴라에서 채운 초안이에요. 아래 내용을 확인하고 고친 뒤 저장해 주세요.</b>
          {seed.notes.length > 0 && (
            <details>
              <summary>규칙으로 옮기지 않은 혜택 {seed.notes.length}개 (원문)</summary>
              <ul>{seed.notes.map((n) => <li key={n}>{n}</li>)}</ul>
            </details>
          )}
        </div>
      )}
      <fieldset className="cs-fields" disabled={busy}>
        <label>
          카드
          <select value={draft.card_id} onChange={(e) => patch({ card_id: e.target.value })} disabled={!!base}>
            {data.cards.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          약관 출처
          <input value={draft.source} maxLength={200} required onChange={(e) => patch({ source: e.target.value })} placeholder="상품설명서 2026.01" />
        </label>
        <label>
          적용 시작일
          <input type="date" required value={draft.effective_from} onChange={(e) => patch({ effective_from: e.target.value })} />
        </label>
        <label>
          적용 종료일
          <input type="date" value={draft.effective_until ?? ''} onChange={(e) => patch({ effective_until: e.target.value || null })} />
        </label>
        <label>
          연회비 (원)
          <MoneyInput value={draft.annual_fee ?? ''} onChange={(e) => patch({ annual_fee: optional(e.target.value) })} placeholder="미입력" />
        </label>
        <label>
          연회비 청구월
          <select value={draft.fee_month ?? ''} onChange={(e) => patch({ fee_month: e.target.value ? Number(e.target.value) : null })}>
            <option value="">미입력</option>
            {Array.from({ length: 12 }, (_, i) => (
              <option key={i} value={i + 1}>
                {i + 1}월
              </option>
            ))}
          </select>
        </label>
      </fieldset>

      <fieldset className="cb-rows" disabled={busy}>
        <legend>전월 실적 구간</legend>
        <small>전월 인정 실적이 기준액 이상이면 해당 구간의 월 통합 한도를 적용합니다. 한도를 비우면 제한이 없습니다.</small>
        {draft.tiers.map((t, i) => (
          <div key={i} className="cb-row">
            <label>
              {i + 1}구간 기준액 (원)
              <MoneyInput required value={t.min_prior} onChange={(e) => tier(i, { min_prior: e.target.value.trim() })} />
            </label>
            <label>
              월 통합 한도 (원)
              <MoneyInput value={t.cap ?? ''} placeholder="제한 없음" onChange={(e) => tier(i, { cap: optional(e.target.value) })} />
            </label>
            {draft.tiers.length > 1 && (
              <button
                type="button"
                className="outline"
                onClick={() =>
                  patch({
                    tiers: draft.tiers.filter((_, j) => j !== i),
                    rules: draft.rules.map((r) =>
                      r.tier_caps && draft.tiers.length > 2 ? { ...r, tier_caps: r.tier_caps.filter((_, j) => j !== i) } : { ...r, tier_caps: null, cap: r.tier_caps ? (r.tier_caps.find((_, j) => j !== i) ?? null) : r.cap },
                    ),
                  })
                }
              >
                구간 삭제
              </button>
            )}
          </div>
        ))}
        {draft.tiers.length < 5 && (
          <button
            type="button"
            className="outline"
            onClick={() => patch({ tiers: [...draft.tiers, { min_prior: '', cap: null }], rules: draft.rules.map((r) => (r.tier_caps ? { ...r, tier_caps: [...r.tier_caps, null] } : r)) })}
          >
            구간 추가
          </button>
        )}
      </fieldset>

      <fieldset className="cb-rows" disabled={busy}>
        <legend>혜택 규칙</legend>
        <small>한 결제에는 대상 업종이 맞는 규칙 중 혜택이 가장 큰 규칙 하나만 적용합니다. 업종을 비우면 전 가맹점입니다. 할부·해외 제외 규칙이 빠지면 다음으로 큰 규칙을 씁니다.</small>
        {draft.rules.map((r, i) => (
          <div key={i} className="cb-row cb-rule">
            <label>
              혜택 이름
              <input value={r.label} maxLength={40} required onChange={(e) => rule(i, { label: e.target.value })} />
            </label>
            <label>
              혜택 방식
              <select
                value={r.flat ? 'flat' : 'rate'}
                onChange={(e) => rule(i, e.target.value === 'flat' ? { rate_bps: 0, flat: '1000' } : { rate_bps: 100, flat: null })}
              >
                <option value="rate">결제액의 %</option>
                <option value="flat">건당 정액</option>
              </select>
            </label>
            {r.flat ? (
              <label>
                건당 할인액 (원)
                <MoneyInput required value={r.flat} onChange={(e) => rule(i, { flat: e.target.value.trim() })} />
              </label>
            ) : (
              <label>
                혜택률 (%)
                <input type="number" min="0.01" max="100" step="0.01" required value={percent(r.rate_bps)} onChange={(e) => rule(i, { rate_bps: toBps(e.target.value) })} />
              </label>
            )}
            <label>
              건당 최소 결제액 (원)
              <MoneyInput required value={r.min_purchase} onChange={(e) => rule(i, { min_purchase: e.target.value.trim() })} />
            </label>
            {r.tier_caps ? (
              r.tier_caps.map((c, k) => (
                <label key={k}>
                  {k + 1}구간 규칙 한도 (원)
                  <MoneyInput
                    value={c ?? ''}
                    placeholder="제한 없음"
                    onChange={(e) => rule(i, { tier_caps: r.tier_caps!.map((x, j) => (j === k ? optional(e.target.value) : x)) })}
                  />
                </label>
              ))
            ) : (
              <label>
                규칙 월 한도 (원)
                <MoneyInput value={r.cap ?? ''} placeholder="제한 없음" onChange={(e) => rule(i, { cap: optional(e.target.value) })} />
              </label>
            )}
            <div className="cb-checks">
              {draft.tiers.length > 1 && (
                <label>
                  <input
                    type="checkbox"
                    checked={!!r.tier_caps}
                    onChange={(e) => rule(i, e.target.checked ? { tier_caps: draft.tiers.map(() => r.cap), cap: null } : { tier_caps: null, cap: r.tier_caps?.[0] ?? null })}
                  />
                  실적 구간마다 한도가 다름
                </label>
              )}
              <label>
                <input type="checkbox" checked={!!r.exclude_installment} onChange={(e) => rule(i, { exclude_installment: e.target.checked })} />
                할부 결제 제외
              </label>
              <label>
                <input type="checkbox" checked={!!r.exclude_overseas} onChange={(e) => rule(i, { exclude_overseas: e.target.checked })} />
                해외 결제 제외
              </label>
            </div>
            <div className="cb-wide">
              <span>대상 업종</span>
              <CategoryChoice label={'혜택 ' + (i + 1) + ' 대상 업종'} value={r.category_ids} categories={data.categories} empty="전 가맹점" onChange={(ids) => rule(i, { category_ids: ids })} />
            </div>
            {draft.rules.length > 1 && (
              <button type="button" className="outline" onClick={() => patch({ rules: draft.rules.filter((_, j) => j !== i) })}>
                규칙 삭제
              </button>
            )}
          </div>
        ))}
        {draft.rules.length < 10 && (
          <button type="button" className="outline" onClick={() => patch({ rules: [...draft.rules, emptyRule()] })}>
            규칙 추가
          </button>
        )}
      </fieldset>

      <fieldset className="cb-rows" disabled={busy}>
        <legend>실적·혜택 제외 업종</legend>
        <small>제외 업종 결제는 전월 실적에 넣지 않고 혜택도 계산하지 않습니다.</small>
        <CategoryChoice label="제외 업종" value={draft.excluded} categories={data.categories} empty="제외 없음" onChange={(ids) => patch({ excluded: ids })} />
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={busy}>
        {busy ? '저장 중' : submitLabel}
      </button>
    </form>
  )
}

export function PerformanceForm({
  card,
  month,
  current,
  onSave,
}: {
  card: string
  month: string
  current: { amount: string; source: string } | null
  onSave: (amount: string | null, source: string) => Promise<void>
}) {
  const [amount, setAmount] = useState(current?.amount ?? '')
  const [source, setSource] = useState(current?.source ?? '')
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  async function run(value: string | null) {
    if (value !== null && (!/^(0|[1-9]\d{0,14})$/.test(value) || !source.trim())) return fail('실적 금액과 확인 출처를 입력하세요.')
    setBusy(true)
    fail('')
    try {
      await onSave(value, source)
    } catch (err) {
      fail(err instanceof Error ? err.message : '실적을 저장하지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="cb-editor"
      onSubmit={(e) => {
        e.preventDefault()
        void run(amount.trim())
      }}
      data-card={card}
    >
      <p>{month} 카드사 인정 실적을 입력하면 원장 추정 대신 이 금액으로 다음 달 혜택 구간을 판단합니다. 원장 금액은 바뀌지 않습니다.</p>
      <fieldset className="cs-fields" disabled={busy}>
        <label>
          카드사 인정 실적 (원)
          <MoneyInput required value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        <label>
          확인 출처
          <input maxLength={200} required value={source} onChange={(e) => setSource(e.target.value)} placeholder="카드사 앱 실적 조회" />
        </label>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <div className="iv-tools">
        <button type="submit" disabled={busy}>
          실적 저장
        </button>
        {current && (
          <button type="button" className="outline" disabled={busy} onClick={() => void run(null)}>
            입력값 삭제
          </button>
        )}
      </div>
    </form>
  )
}
