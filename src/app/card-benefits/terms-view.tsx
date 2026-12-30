'use client'
import { useState } from 'react'
import { ruleConditions, ruleHow, ruleWhere, won, type BenefitRule, type BenefitTier, type BenefitWorkspace } from '@/lib/card-benefits'
import { presetDraft, type CardPreset } from '@/lib/card-presets'
import type { TermsInput } from './data'
import type { TermsSeed } from './gorilla-draft'

/** Terms in words: prior-spend tiers, then one row per benefit. */
export function TermsSummary({ tiers, rules, notes, name }: { tiers: BenefitTier[]; rules: BenefitRule[]; notes?: string[]; name: (id: string) => string }) {
  const free = tiers.length === 1 && tiers[0].min_prior === '0'
  return (
    <div className="cb-summary">
      <dl className="cb-tiers">
        {free ? (
          <div><dt>지난달 실적</dt><dd>조건 없음{tiers[0].cap && ' · 월 ' + won(tiers[0].cap) + '까지'}</dd></div>
        ) : tiers.map((t) => (
          <div key={t.min_prior}><dt>지난달 {won(t.min_prior)} 이상</dt><dd>{t.cap ? '월 ' + won(t.cap) + '까지' : '한도 없음'}</dd></div>
        ))}
      </dl>
      <ul className="cb-rules">
        {rules.map((r) => (
          <li key={r.label}>
            <div><b>{r.label}</b><strong>{ruleHow(r)}</strong></div>
            <span>{ruleWhere(r, name)}</span>
            <small>{ruleConditions(r).join(' · ')}</small>
          </li>
        ))}
      </ul>
      {!!notes?.length && (
        <details className="cb-notes">
          <summary>계산에 넣지 않은 조건과 혜택 {notes.length}개</summary>
          <ul>{notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </details>
      )}
    </div>
  )
}

/** Terms already written out from the card company's page: read, then save as they are or open them in the editor. */
export function PresetReview({ card, preset, data, today, onSave, onEdit }: {
  card: BenefitWorkspace['cards'][number]
  preset: CardPreset
  data: BenefitWorkspace
  today: string
  onSave: (terms: TermsInput) => Promise<void>
  onEdit: (seed: TermsSeed) => void
}) {
  const draft = presetDraft(preset, data.categories)
  const first = data.lines.filter((l) => l.card_id === card.id).map((l) => l.date).sort()[0]
  const [from, setFrom] = useState((first ?? today).slice(0, 7) + '-01')
  const [request] = useState(() => crypto.randomUUID())
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const name = (id: string) => data.categories.find((c) => c.id === id)?.name ?? '미분류'

  async function save() {
    setBusy(true)
    fail('')
    try {
      await onSave({ ...draft, card_id: card.id, effective_from: from, effective_until: null, fee_month: null, excluded: [], request_id: request })
    } catch (err) {
      fail(err instanceof Error ? err.message : '약관을 저장하지 못했습니다.')
      setBusy(false)
    }
  }

  return (
    <div className="cb-editor">
      <p>
        <b>{preset.name}</b>의 혜택을 정리해 두었어요. 내 카드가 맞는지, 조건이 맞는지 확인하고 저장해 주세요.{' '}
        <a href={preset.url} target="_blank" rel="noopener noreferrer">{preset.source} ↗</a>
      </p>
      <TermsSummary tiers={draft.tiers} rules={draft.rules} notes={draft.notes} name={name} />
      <div className="cb-preset-save">
        <label>
          적용 시작일
          <input type="date" required value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <button type="button" disabled={busy || !from} onClick={() => void save()}>{busy ? '저장 중' : '이 내용으로 저장'}</button>
        <button type="button" className="outline" disabled={busy} onClick={() => onEdit(draft)}>고쳐서 저장</button>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
