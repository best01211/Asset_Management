'use client'

import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { cardKindLabels } from '@/lib/payment-cards'
import type { CardKind, PaymentCard } from '@/lib/payment-cards'

type Account = { id: string; name: string }
type Draft = { id?: string; name: string; kind: CardKind; account_id: string; settlement_account_id: string; active: boolean }

const blank: Draft = { name: '', kind: 'check', account_id: '', settlement_account_id: '', active: true }

function message(status: number, error?: string) {
  if (status === 401) return '조회하거나 저장하려면 로그인이 필요합니다.'
  if (status === 409 || error === 'CARD_IN_USE') return '이미 거래에 쓰인 체크카드는 연결 통장을 바꿀 수 없습니다.'
  if (status === 404) return '카드나 통장을 찾지 못했습니다. 새로고침 후 다시 시도해 주세요.'
  if (status === 400 || status === 422) return '카드 이름과 통장을 확인해 주세요.'
  return '요청 결과를 확인하지 못했습니다. 다시 시도해 주세요.'
}

/** Cards and the accounts they pay from. One account can carry several check cards. */
export default function PaymentCards() {
  const [cards, setCards] = useState<PaymentCard[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [revision, setRevision] = useState(0)
  const [listError, setListError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/payment-cards', { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error(message(response.status))
        const data = await response.json()
        setCards(data.cards)
        setAccounts(data.accounts)
        setListError('')
      })
      .catch((error: Error) => { if (!controller.signal.aborted) setListError(error.message) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [revision])

  const accountName = (id: string | null) => (id && accounts.find((account) => account.id === id)?.name) || '—'
  const sorted = [...cards].sort((a, b) => Number(b.active) - Number(a.active)
    || (a.kind === b.kind ? 0 : a.kind === 'credit' ? 1 : -1)
    || accountName(a.kind === 'check' ? a.account_id : a.settlement_account_id)
      .localeCompare(accountName(b.kind === 'check' ? b.account_id : b.settlement_account_id))
    || a.name.localeCompare(b.name))

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || saving) return
    setSaving(true)
    setNotice('')
    try {
      const response = await fetch('/api/payment-cards', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft),
      })
      if (!response.ok) {
        const body = await response.json().catch(() => ({}))
        setNotice(message(response.status, body.error))
        return
      }
      setNotice(draft.name.trim() + (draft.id ? ' 카드를 수정했습니다.' : ' 카드를 추가했습니다.'))
      setDraft(null)
      setLoading(true)
      setRevision((value) => value + 1)
    } catch {
      setNotice('저장 결과를 확인하지 못했습니다. 다시 시도해 주세요.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="connected-review">
      <section className="panel" aria-labelledby="card-list" aria-busy={loading}>
        <div className="section-heading">
          <h2 id="card-list">카드</h2>
          <button type="button" disabled={loading || saving} onClick={() => { setDraft({ ...blank }); setNotice('') }}>카드 추가</button>
        </div>
        {loading && <p role="status">카드를 불러오는 중입니다.</p>}
        {listError && <p role="alert">{listError}</p>}
        {!loading && !listError && !cards.length && <p>등록된 카드가 없습니다.</p>}
        {!listError && cards.length > 0 && <div className="table-scroll"><table>
          <thead><tr><th scope="col">카드</th><th scope="col">종류</th><th scope="col">결제 통장</th><th scope="col">작업</th></tr></thead>
          <tbody>{sorted.map((card) => (
            <tr key={card.id}>
              <th scope="row">{card.name}{!card.active && <><br /><small>사용 안 함</small></>}</th>
              <td>{cardKindLabels[card.kind]}</td>
              <td>{card.kind === 'check' ? accountName(card.account_id)
                : <>{accountName(card.settlement_account_id)}<br /><small>카드값이 빠져나가는 통장</small></>}</td>
              <td><button type="button" className="outline" aria-label={card.name + ' 수정'} disabled={saving} onClick={() => {
                setDraft({ id: card.id, name: card.name, kind: card.kind, account_id: card.account_id,
                  settlement_account_id: card.settlement_account_id ?? '', active: card.active })
                setNotice('')
              }}>수정</button></td>
            </tr>
          ))}</tbody>
        </table></div>}
        <p className="recovery-message">한 통장에 체크카드를 여러 장 연결할 수 있습니다. 지출을 입력할 때 카드를 고르면 통장이 자동으로 정해집니다.</p>
      </section>
      <section className="panel" aria-labelledby="card-form-title">
        <h2 id="card-form-title">{draft?.id ? '카드 수정' : '카드 추가'}</h2>
        {draft ? <form key={draft.id ?? 'new'} onSubmit={save}>
          <div className="fields">
            <label>카드 이름<input value={draft.name} maxLength={100} required disabled={saving}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
            <label>종류<select value={draft.kind} disabled={saving || Boolean(draft.id)}
              onChange={(event) => setDraft({ ...draft, kind: event.target.value as CardKind })}>
              <option value="check">체크카드</option><option value="credit">신용카드</option>
            </select></label>
            {draft.kind === 'check'
              ? <label>연결 통장<select value={draft.account_id} required disabled={saving}
                onChange={(event) => setDraft({ ...draft, account_id: event.target.value })}>
                <option value="">통장 선택</option>
                {accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
              </select></label>
              : <label>카드값 결제 통장<select value={draft.settlement_account_id} disabled={saving}
                onChange={(event) => setDraft({ ...draft, settlement_account_id: event.target.value })}>
                <option value="">정하지 않음</option>
                {accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
              </select></label>}
            <label className="checkbox"><input type="checkbox" checked={draft.active} disabled={saving}
              onChange={(event) => setDraft({ ...draft, active: event.target.checked })} /> 사용 중</label>
          </div>
          {draft.kind === 'credit' && !draft.id && <p>신용카드를 추가하면 카드값을 기록하는 부채 계좌가 카드 이름으로 함께 만들어집니다.</p>}
          {draft.kind === 'credit' && <p>카드 명세서의 납부 계좌는 이 결제 통장으로 미리 채워집니다.</p>}
          <div className="row-actions">
            <button type="submit" disabled={saving}>{saving ? '저장 중' : draft.id ? '수정 저장' : '카드 추가'}</button>
            <button type="button" className="outline" disabled={saving} onClick={() => setDraft(null)}>취소</button>
          </div>
        </form> : <p className="recovery-message">카드를 추가하거나 목록에서 수정할 카드를 고르세요.</p>}
        <p role="status" className="recovery-message">{notice}</p>
      </section>
    </div>
  )
}
