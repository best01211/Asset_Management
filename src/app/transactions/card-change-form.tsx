'use client'

import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { PaymentCard } from '@/lib/payment-cards'

/** Moves confirmed purchases paid from one account to a check card of that account, or to no card. */
export default function CardChangeForm({ ids, accountId, currentId, onClose, onSaved }: {
  ids: string[]; accountId: string; currentId?: string | null; onClose: () => void; onSaved: (message: string) => void
}) {
  const [cards, setCards] = useState<PaymentCard[] | null>(null)
  const [target, setTarget] = useState(currentId === undefined ? '' : currentId ?? 'none')
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/payment-cards', { cache: 'no-store', signal: controller.signal }).then(async (response) => {
      if (!response.ok) throw new Error()
      const data: { cards: PaymentCard[] } = await response.json()
      if (!controller.signal.aborted) {
        setCards(data.cards.filter((card) => card.kind === 'check' && card.account_id === accountId && (card.active || card.id === currentId)))
      }
    }).catch(() => { if (!controller.signal.aborted) setMessage('카드를 불러오지 못했습니다.') })
    return () => controller.abort()
  }, [accountId, currentId])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!target || saving) return
    const name = target === 'none' ? '카드 없음' : cards?.find((card) => card.id === target)?.name ?? '선택한 카드'
    setSaving(true)
    setMessage('')
    try {
      const response = await fetch('/api/transactions/cards', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transaction_ids: ids, card_id: target === 'none' ? null : target }),
      })
      const body: { saved?: number; failed?: unknown[] } = await response.json().catch(() => ({}))
      if (response.status === 401) { setMessage('로그인이 필요합니다.'); return }
      if (!response.ok || body.saved === undefined) throw new Error()
      onSaved(body.failed?.length
        ? body.saved + '건은 ' + name + '(으)로 바꿨고, ' + body.failed.length + '건은 바꾸지 못했습니다.'
        : (ids.length > 1 ? body.saved + '건의 ' : '') + '카드를 ' + name + '(으)로 바꿨습니다.')
    } catch { setMessage('카드를 바꾸지 못했습니다. 같은 통장의 체크카드인지 확인해 주세요.') }
    finally { setSaving(false) }
  }

  return <form className="transaction-annotation" onSubmit={save} data-saving={saving}>
    <label>{ids.length > 1 ? '선택한 ' + ids.length + '건의 카드' : '카드'}
      <select value={target} required disabled={saving || !cards} onChange={(event) => setTarget(event.target.value)}>
        {!cards ? <option value="">불러오는 중</option> : <>
          <option value="" disabled>카드 선택</option>
          {cards.map((card) => <option key={card.id} value={card.id}>{card.name}{card.active ? '' : ' (사용 안 함)'}</option>)}
          <option value="none">카드 없음 (계좌에서 바로 결제)</option>
        </>}
      </select></label>
    {cards && !cards.length && <p>이 통장에 연결된 체크카드가 없습니다.</p>}
    <p>같은 통장에 연결된 체크카드로만 바꿀 수 있습니다. 금액과 통장 잔액은 그대로이고, 카드 혜택·전월 실적 계산에 반영됩니다.</p>
    <div className="row-actions">
      <button type="submit" disabled={saving || !target || (currentId !== undefined && target === (currentId ?? 'none'))}>{saving ? '바꾸는 중' : '바꾸기'}</button>
      <button type="button" className="outline" disabled={saving} onClick={onClose}>취소</button>
    </div>
    {message && <p role="status">{message}</p>}
  </form>
}
