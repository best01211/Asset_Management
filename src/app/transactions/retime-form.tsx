'use client'

import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { formatSeoulTime } from '@/lib/format-finance'
import './retime-form.css'

const reasons = ['은행 알림으로 실제 시각 확인', '시각을 추정해 기록함', '결제 알림 시각과 다름']
const errors: Record<string, string> = {
  TRANSACTION_ALREADY_REVERSED: '이미 정정했거나 시각을 고친 거래예요. 목록을 새로 고쳐 주세요.',
  SAME_OCCURRED_AT: '지금 기록된 시각과 같아요. 다른 시각을 골라 주세요.',
  PURCHASE_HAS_REFUNDS: '환불 기록이 있는 구매는 시각을 고칠 수 없어요.',
  TRANSFER_HAS_FEE: '수수료가 붙은 이체는 시각을 고칠 수 없어요.',
  TRANSFER_LINKED_TO_GOAL: '목표 저축으로 옮긴 이체예요. 목표 저축 화면에서 정리해 주세요.',
  CARD_PAYMENT_ON_STATEMENT: '카드 명세서에 반영한 대금이에요. 카드 명세서 화면에서 먼저 빼 주세요.',
  CATEGORY_UNAVAILABLE: '이 구매의 카테고리를 지금은 쓸 수 없어요. 카테고리를 다시 켠 뒤 고쳐 주세요.',
  ACCOUNT_CATEGORY_MISMATCH: '이 구매의 계좌나 카테고리를 지금은 쓸 수 없어요.',
  MOVEMENT_ACCOUNT_MISMATCH: '이 기록의 계좌를 지금은 쓸 수 없어요.',
  CARD_ACCOUNT_MISMATCH: '이 구매의 카드를 지금은 쓸 수 없어요.',
  INVALID_INPUT: '날짜·시각과 사유를 확인해 주세요. 미래 시각은 쓸 수 없어요.',
  TRANSACTION_NOT_FOUND: '시각을 고칠 거래를 찾지 못했어요.',
}

/** The Seoul wall-clock value of a moment, for a date-time input. */
const seoulInput = (milliseconds: number) => new Date(milliseconds + 9 * 3_600_000).toISOString().slice(0, 16)

export type Retimed = { transaction_id: string; revision: number }

/**
 * Moves a confirmed transaction to a new date and time. Only the time changes: the original is corrected and the same
 * transaction is recorded again at the new time, in one step.
 */
export default function RetimeForm({ transactionId, current, what, onDone, onClose }: {
  transactionId: string; current: string; what: string
  onDone: (result: Retimed, message: string) => void; onClose: () => void
}) {
  const [at, setAt] = useState(() => seoulInput(Date.parse(current)))
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  // One key per filled-in request, so a repeated click records the move once.
  const request = useRef<{ fingerprint: string; id: string } | null>(null)
  const [max] = useState(() => seoulInput(Date.now()))
  const next = at ? at + ':00+09:00' : ''
  const changed = Boolean(next) && Date.parse(next) !== Date.parse(current)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const text = reason.trim()
    if (saving || !changed || !text || text.length > 200) return
    if (Date.parse(next) > Date.now()) { setMessage(errors.INVALID_INPUT); return }
    const fingerprint = transactionId + '|' + next + '|' + text
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, id: crypto.randomUUID() }
    setSaving(true)
    setMessage('')
    try {
      const response = await fetch('/api/account-activity', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'transaction_retiming', transaction_id: transactionId, at: next, reason: text, request_id: request.current.id }),
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) { setMessage(errors[body.error] ?? what + ' 시각을 고치지 못했어요.'); return }
      onDone(body as Retimed, what + ' 시각을 ' + formatSeoulTime(next) + '(으)로 고쳤어요.')
    } catch {
      setMessage(what + ' 시각을 고치지 못했어요.')
    } finally { setSaving(false) }
  }

  return <form className="transaction-annotation retime-form" onSubmit={(event) => void submit(event)} aria-label="시각 정정">
    <p>시각만 바뀌어요. 금액·계좌·카드·카테고리·메모는 그대로 다시 기록하고, 원래 기록은 정정 기록과 함께 목록에서 숨겨요.</p>
    <div className="retime-times">
      <span><small>지금 기록</small>{formatSeoulTime(current)}</span>
      <span aria-hidden="true">→</span>
      <label><small>새 날짜·시각</small>
        <input type="datetime-local" step={60} max={max} value={at} required disabled={saving} onChange={(event) => setAt(event.target.value)} /></label>
    </div>
    <label>사유<input value={reason} maxLength={200} required disabled={saving} placeholder="왜 고치는지 적어 주세요"
      onChange={(event) => setReason(event.target.value)} /></label>
    <div className="row-actions transaction-tag-options" aria-label="자주 쓰는 사유">
      {reasons.map((item) => <button type="button" className="outline" key={item} aria-pressed={reason === item} disabled={saving}
        onClick={() => setReason(item)}>{item}</button>)}
    </div>
    <div className="row-actions"><button type="submit" disabled={saving || !changed || !reason.trim()}>{saving ? '고치는 중' : '시각 고치기'}</button>
      <button type="button" className="outline" disabled={saving} onClick={onClose}>취소</button></div>
    {message && <p className="home-note" role="alert">{message}</p>}
  </form>
}
