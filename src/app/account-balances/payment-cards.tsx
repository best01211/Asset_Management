'use client'

import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { CardKind, PaymentCard } from '@/lib/payment-cards'
import type { GorillaCard } from '@/lib/card-gorilla'
import CardImage from '../card-image'
import GorillaFinder, { gorillaPage, linkGorilla } from '../gorilla-finder'

type Account = { id: string; name: string }
type Gorilla = { id: number; name?: string; image_url: string | null }
type Draft = { id?: string; name: string; kind: CardKind; account_id: string; settlement_account_id: string; active: boolean; gorilla: Gorilla | null }

const blank: Draft = { name: '', kind: 'check', account_id: '', settlement_account_id: '', active: true, gorilla: null }

function message(status: number, error?: string) {
  if (status === 401) return '조회하거나 저장하려면 로그인이 필요합니다.'
  if (status === 409 || error === 'CARD_IN_USE') return '이미 거래에 쓰인 체크카드는 연결 통장을 바꿀 수 없습니다.'
  if (status === 404) return '카드나 통장을 찾지 못했습니다. 새로고침 후 다시 시도해 주세요.'
  if (status === 400 || status === 422) return '카드 이름과 통장을 확인해 주세요.'
  return '요청 결과를 확인하지 못했습니다. 다시 시도해 주세요.'
}

/** Cards grouped by the account they pay from. One account can carry several check cards. */
export default function PaymentCards() {
  const [cards, setCards] = useState<PaymentCard[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [revision, setRevision] = useState(0)
  const [listError, setListError] = useState('')
  const [notice, setNotice] = useState('')
  const [finding, setFinding] = useState(false)
  const [linking, setLinking] = useState(false)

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

  const accountName = (id: string) => accounts.find((account) => account.id === id)?.name || '결제 통장 미정'
  // A check card sits under the account it spends from; a credit card under the account its bill is paid from.
  const home = (card: PaymentCard) => (card.kind === 'check' ? card.account_id : card.settlement_account_id ?? '')
  const groups = [...new Set(cards.map(home))]
    .map((id) => ({
      id,
      name: id ? accountName(id) : '결제 통장 미정',
      cards: cards.filter((card) => home(card) === id).sort((a, b) => Number(b.active) - Number(a.active)
        || (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'check' ? -1 : 1)),
    }))
    .sort((a, b) => Number(!a.id) - Number(!b.id) || a.name.localeCompare(b.name))

  function edit(card: PaymentCard) {
    setDraft({ id: card.id, name: card.name, kind: card.kind, account_id: card.account_id,
      settlement_account_id: card.settlement_account_id ?? '', active: card.active,
      gorilla: card.gorilla_id ? { id: card.gorilla_id, image_url: card.image_url ?? null } : null })
    setFinding(false)
    setNotice('')
  }

  // A saved card is linked at once; a new card keeps the pick and is linked right after it is added.
  async function link(card: Gorilla | null, fresh = false) {
    if (!draft) return
    if (!draft.id) {
      setDraft({ ...draft, gorilla: card, name: draft.name.trim() || card?.name || '' })
      setFinding(false)
      return
    }
    setLinking(true)
    setNotice('')
    try {
      const saved = await linkGorilla(draft.id, card, fresh)
      const gorilla = saved.gorilla_id ? { id: saved.gorilla_id, name: saved.card?.name ?? card?.name, image_url: saved.image_url } : null
      setDraft({ ...draft, gorilla })
      setCards((list) => list.map((c) => (c.id === draft.id ? { ...c, gorilla_id: saved.gorilla_id, image_url: saved.image_url } : c)))
      setFinding(false)
      setNotice(!gorilla ? '카드고릴라 연결을 끊었습니다.' : fresh ? '카드고릴라에서 다시 불러왔습니다.' : '카드고릴라 카드를 연결했습니다.')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '카드고릴라에서 가져오지 못했어요. 직접 입력해 주세요.')
    } finally {
      setLinking(false)
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || saving) return
    setSaving(true)
    setNotice('')
    try {
      const response = await fetch('/api/payment-cards', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft),
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        setNotice(message(response.status, body.error))
        return
      }
      let linked = ''
      if (!draft.id && draft.gorilla && typeof body.id === 'string') {
        linked = await linkGorilla(body.id, draft.gorilla).then(() => '', () => ' 카드고릴라 연결은 하지 못했어요. 카드를 눌러 다시 연결해 주세요.')
      }
      setNotice(draft.name.trim() + (draft.id ? ' 카드를 수정했습니다.' : ' 카드를 추가했습니다.') + linked)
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
    <section className="panel card-groups" aria-labelledby="card-list" aria-busy={loading}>
      <div className="section-heading">
        <h2 id="card-list">카드</h2>
        <button type="button" disabled={loading || saving} onClick={() => { setDraft({ ...blank }); setFinding(false); setNotice('') }}>카드 추가</button>
      </div>
      {loading && <p role="status">카드를 불러오는 중입니다.</p>}
      {listError && <p role="alert">{listError}</p>}
      {!loading && !listError && !cards.length && <p>등록된 카드가 없습니다. 카드 추가를 눌러 체크카드나 신용카드를 등록하세요.</p>}
      {!listError && groups.map((group) => (
        <div key={group.id || 'none'} className="card-group">
          <strong>{group.name}</strong>
          <div className="card-chips">{group.cards.map((card) => (
            <button key={card.id} type="button" disabled={saving} aria-pressed={draft?.id === card.id}
              className={!card.active ? 'inactive' : card.kind === 'credit' ? 'credit' : undefined}
              aria-label={card.name + ' 수정'} onClick={() => edit(card)}>
              {card.image_url && <CardImage src={card.image_url} name={card.name} size="xs" />}
              {card.name}<small>{!card.active ? '사용 안 함' : card.kind === 'credit' ? '신용 · 카드값 결제' : '체크'}</small>
            </button>
          ))}</div>
        </div>
      ))}
      {draft && <form key={draft.id ?? 'new'} className="card-editor" onSubmit={save} aria-labelledby="card-form-title">
        <h3 id="card-form-title">{draft.id ? '카드 수정' : '카드 추가'}</h3>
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
        <div className="card-gorilla">
          <CardImage src={draft.gorilla?.image_url} name={draft.gorilla?.name ?? draft.name ?? '카드'} size="md" />
          <div>
            <b>{draft.gorilla ? '카드고릴라 ' + (draft.gorilla.name ?? '카드 #' + draft.gorilla.id) : '카드고릴라 연결 안 됨'}</b>
            <small>{draft.gorilla
              ? <>카드 이미지를 보여 주고, 카드 혜택 화면에서 혜택 초안을 가져와요. <a href={gorillaPage(draft.gorilla.id)} target="_blank" rel="noreferrer noopener">카드고릴라에서 보기</a></>
              : '같은 카드를 찾아 연결하면 카드 이미지와 혜택 초안을 가져올 수 있어요. 연결하지 않아도 카드는 그대로 쓸 수 있어요.'}</small>
          </div>
          <div className="row-actions">
            <button type="button" className="outline" disabled={saving || linking} onClick={() => setFinding(!finding)}>{finding ? '찾기 닫기' : draft.gorilla ? '다른 카드 찾기' : '카드고릴라에서 찾기'}</button>
            {draft.gorilla && draft.id && <button type="button" className="outline" disabled={saving || linking} onClick={() => void link(draft.gorilla, true)}>다시 불러오기</button>}
            {draft.gorilla && <button type="button" className="outline" disabled={saving || linking} onClick={() => void link(null)}>연결 끊기</button>}
          </div>
        </div>
        {finding && <GorillaFinder initialQuery={draft.name} kind={draft.kind} picked={draft.gorilla?.id} busy={linking}
          onPick={(card: GorillaCard) => void link({ id: card.id, name: card.name, image_url: card.image_url })} />}
        {draft.kind === 'credit' && !draft.id && <p>신용카드를 추가하면 카드값을 기록하는 부채 계좌가 카드 이름으로 함께 만들어집니다.</p>}
        {draft.kind === 'credit' && <p>카드 명세서의 납부 계좌는 이 결제 통장으로 미리 채워집니다.</p>}
        <div className="row-actions">
          <button type="submit" disabled={saving}>{saving ? '저장 중' : draft.id ? '수정 저장' : '카드 추가'}</button>
          <button type="button" className="outline" disabled={saving} onClick={() => setDraft(null)}>닫기</button>
        </div>
      </form>}
      <p role="status" className="recovery-message">{notice || '카드를 누르면 고칠 수 있습니다. 한 통장에 체크카드를 여러 장 연결할 수 있고, 지출을 입력할 때 카드를 고르면 통장이 자동으로 정해집니다.'}</p>
    </section>
  )
}
