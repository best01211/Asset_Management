'use client'

import { useCallback, useEffect, useState } from 'react'
import CategoryPicker from '../category-picker'
import type { CategoryOption } from '@/lib/category-catalog'
import type { MovementCard, MovementSuggestion } from '@/lib/bank-movement-suggestion'

type Movement = {
  id: string; account_id: string; account_name: string; direction: 'in' | 'out'; amount_minor: number | string
  occurred_at: string; counterparty: string | null; pair_id: string | null; version: number; card_purchase_id: string | null
  /** A purchase on a credit card of the same issuer that this withdrawal probably paid: its status, and its transaction once confirmed. */
  credit_purchase_status?: 'pending_review' | 'confirmed' | null; credit_purchase_transaction_id?: string | null
  suggestion?: MovementSuggestion | null
}
type Data = { movements: Movement[]; accounts: { id: string; name: string }[]; cards: MovementCard[]; expense_categories: CategoryOption[]; income_categories: CategoryOption[] }
/** A paired withdrawal and deposit are one row and one transfer; any other movement is a row on its own. */
type Unit = { out: Movement | null; in: Movement | null }
type Choice = '' | 'expense' | 'income' | 'transfer' | 'dismiss' | 'out-expense' | 'in-income' | 'dismiss-both'

const won = (v: number | string) => Number(v).toLocaleString('ko-KR') + '원'
const when = (iso: string) => new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
}).format(new Date(iso))
const errors: Record<string, string> = {
  STALE_OR_NOT_REVIEWABLE: '이미 처리했거나 바뀐 항목입니다. 목록을 새로 불러왔습니다.',
  INVALID_INPUT: '선택한 내용을 확인해 주세요.',
}

function units(list: Movement[]): Unit[] {
  const byId = new Map(list.map((m) => [m.id, m]))
  const shown = new Set<string>()
  return list.flatMap((m) => {
    if (shown.has(m.id)) return []
    shown.add(m.id)
    const p = m.pair_id ? byId.get(m.pair_id) : undefined
    const partner = p && p.direction !== m.direction && !shown.has(p.id) ? p : undefined
    if (partner) shown.add(partner.id)
    return [{ out: m.direction === 'out' ? m : partner ?? null, in: m.direction === 'in' ? m : partner ?? null }]
  })
}

async function decide(m: Movement, action: string, extra: { category_id?: string; other_account_id?: string; card_id?: string } = {}) {
  const res = await fetch('/api/bank-movements', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: m.id, expected_version: m.version, action, ...extra }),
  })
  const body = await res.json().catch(() => null) as { error?: string } | null
  if (!res.ok) throw new Error(errors[body?.error ?? ''] ?? '기록하지 못했습니다. 다시 시도해 주세요.')
}

/** The deposits and withdrawals read from bank app notifications, waiting for the user to say what each one was. */
export default function BankMovements() {
  const [data, setData] = useState<Data | null>(null)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const [choice, setChoice] = useState<Choice>('')
  const [category, setCategory] = useState('')
  const [other, setOther] = useState('')
  const [card, setCard] = useState('')
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/bank-movements', { cache: 'no-store' })
      if (!res.ok) throw new Error()
      const next = await res.json() as Data
      setData(next); setFailed(false)
      return next
    } catch { setFailed(true); return null }
  }, [])
  useEffect(() => {
    let active = true
    fetch('/api/bank-movements', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error())))
      .then((next: Data) => { if (active) setData(next) })
      .catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [])

  function toggle(key: string) {
    setOpen(open === key ? null : key); setChoice(''); setCategory(''); setOther(''); setCard(''); setNotice('')
  }
  async function run(done: string, work: () => Promise<void>) {
    setSaving(true); setNotice('')
    try { await work(); setNotice(done); setOpen(null) } catch (e) { setNotice((e as Error).message) }
    await load()
    setSaving(false)
  }

  if (failed && !data) return <p className="home-note bm-note" role="status">입출금 확인 목록을 불러오지 못했습니다.</p>
  if (!data) return null
  const list = units(data.movements)
  if (!list.length) return notice ? <p className="home-note bm-note" role="status">{notice}</p> : null

  return <section className="panel bank-movements" aria-labelledby="bm-title">
    <div className="bm-head">
      <h2 id="bm-title">입출금 확인 <span className="queue-badge">{list.length}</span></h2>
      <p>은행 앱 알림으로 들어온 입금·출금입니다. 내 계좌끼리 같은 금액이 오간 건 이체 하나로 묶었습니다.</p>
    </div>
    <ul className="bm-list">
      {list.map((u) => {
        const main = (u.out ?? u.in)!
        const key = main.id
        const paired = !!(u.out && u.in)
        const overlap = !paired && u.out?.card_purchase_id
        const onCredit = !paired && !overlap ? u.out?.credit_purchase_status : null
        const isOpen = open === key
        const suggestion = !onCredit ? main.suggestion : null
        const paidFrom = choice === 'out-expense' ? u.out : choice === 'expense' ? main : null
        const cards = paidFrom ? data.cards.filter((c) => c.account_id === paidFrom.account_id) : []
        const others = data.accounts.filter((a) => a.id !== main.account_id)
        return <li key={key} data-open={isOpen || undefined} ref={isOpen ? (el) => { el?.scrollIntoView({ block: 'nearest' }) } : undefined}>
          <div className="bm-row">
            <span className="bm-when">{when(main.occurred_at)}</span>
            <span className="bm-what">
              <b>{paired ? `${u.out!.account_name} → ${u.in!.account_name}` : main.account_name}</b>
              <small>{paired ? '내 계좌 이체' : main.direction === 'out' ? '출금' : '입금'}{main.counterparty && ' · ' + main.counterparty}
                {onCredit === 'confirmed' && <em>신용카드로 확정한 결제와 같은 출금 같아요. 정정하고 체크카드로 다시 넣으면 묶입니다.</em>}
                {onCredit === 'pending_review' && <em>승인 대기 중인 신용카드 결제와 같은 출금 같아요. 체크카드로 수정해 승인하면 묶입니다.</em>}
              </small>
              {suggestion && <small>{suggestion.kind === 'transit_bill' ? `교통카드 대금 같아요 · ${suggestion.card_name} · ${suggestion.category_name}` : `카드 페이백 같아요 · ${suggestion.category_name}`}</small>}
              {overlap && <em>체크카드 결제로 이미 들어온 출금 같아요</em>}
            </span>
            <strong className="bm-amount" data-dir={paired ? 'transfer' : main.direction}>{main.direction === 'out' && !paired ? '−' : ''}{won(main.amount_minor)}</strong>
            <span className="bm-actions">
              {paired && <button type="button" disabled={saving} onClick={() => run('이체로 기록했습니다.', () => decide(main, 'transfer'))}>이체로 기록</button>}
              {overlap && <button type="button" disabled={saving} onClick={() => run('겹친 출금을 뺐습니다.', () => decide(main, 'dismiss'))}>겹친 출금 빼기</button>}
              {suggestion && <button type="button" disabled={saving}
                onClick={() => run(suggestion.kind === 'transit_bill' ? `${suggestion.card_name} 교통비로 기록했습니다.` : '페이백 수입으로 기록했습니다.',
                  () => decide(main, suggestion.action, { category_id: suggestion.category_id, card_id: suggestion.card_id ?? undefined }))}>
                {suggestion.kind === 'transit_bill' ? '교통비로 기록' : '페이백으로 기록'}</button>}
              {onCredit === 'confirmed' && u.out?.credit_purchase_transaction_id && <a className="button"
                href={'/account-activity?purchase_id=' + encodeURIComponent(u.out.credit_purchase_transaction_id)}>거래 정정</a>}
              <button type="button" className="outline" aria-expanded={isOpen} disabled={saving} onClick={() => toggle(key)}>{paired || overlap || suggestion ? '다른 방법' : '정하기'}</button>
            </span>
          </div>
          {isOpen && <form className="bm-form" onSubmit={(event) => {
            event.preventDefault()
            if (choice === 'transfer') {
              if (!other) return setNotice('상대 계좌를 골라 주세요.')
              return run('이체로 기록했습니다.', () => decide(main, 'transfer', { other_account_id: other }))
            }
            if (choice === 'expense' || choice === 'income' || choice === 'out-expense' || choice === 'in-income') {
              if (!category) return setNotice('분류를 골라 주세요.')
              const target = choice === 'out-expense' ? u.out! : choice === 'in-income' ? u.in! : main
              const action = choice === 'expense' || choice === 'out-expense' ? 'expense' : 'income'
              return run(action === 'expense' ? '지출로 기록했습니다.' : '수입으로 기록했습니다.', () => decide(target, action, {
                category_id: category, card_id: action === 'expense' && card ? card : undefined,
              }))
            }
            if (choice === 'dismiss') return run('기록하지 않았습니다.', () => decide(main, 'dismiss'))
            if (choice === 'dismiss-both') return run('둘 다 기록하지 않았습니다.', async () => {
              await decide(u.out!, 'dismiss')
              // Dismissing one side frees the other with a new version, so read it again before dismissing it.
              const fresh = (await load())?.movements.find((m) => m.id === u.in!.id)
              if (fresh) await decide(fresh, 'dismiss')
            })
          }}>
            <fieldset disabled={saving}>
              <legend className="home-visually-hidden">처리 방법</legend>
              {(paired ? [
                ['out-expense', '출금은 지출로 기록 (입금은 따로 정해요)'],
                ['in-income', '입금은 수입으로 기록 (출금은 따로 정해요)'],
                ['dismiss-both', '둘 다 기록하지 않기'],
              ] : main.direction === 'out' ? [
                ['expense', '지출로 기록'], ['transfer', '내 다른 계좌로 보낸 이체'], ['dismiss', '기록하지 않기'],
              ] : [
                ['income', '수입으로 기록'], ['transfer', '내 다른 계좌에서 온 이체'], ['dismiss', '기록하지 않기'],
              ]).map(([value, label]) => <label key={value} className="bm-choice">
                <input type="radio" name={'bm-' + key} value={value} checked={choice === value}
                  onChange={() => { setChoice(value as Choice); setCategory(''); setOther(''); setCard('') }} />{label}
              </label>)}
              {(choice === 'expense' || choice === 'out-expense') && (data.expense_categories.length
                ? <CategoryPicker label="지출 분류" items={data.expense_categories} value={category} onChange={setCategory} required />
                : <p className="home-note">지출 분류가 없습니다. 분류를 먼저 만들어 주세요.</p>)}
              {cards.length > 0 && <label className="bm-account">결제한 카드
                <select value={card} onChange={(event) => setCard(event.target.value)}>
                  <option value="">카드 없이 통장에서 나감</option>
                  {cards.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select></label>}
              {(choice === 'income' || choice === 'in-income') && (data.income_categories.length
                ? <CategoryPicker label="수입 분류" items={data.income_categories} value={category} onChange={setCategory} required />
                : <p className="home-note">수입 분류가 없습니다. 분류를 먼저 만들어 주세요.</p>)}
              {choice === 'transfer' && (others.length
                ? <label className="bm-account">{main.direction === 'out' ? '받은 내 계좌' : '보낸 내 계좌'}
                  <select value={other} required onChange={(event) => setOther(event.target.value)}>
                    <option value="">계좌 선택</option>
                    {others.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select></label>
                : <p className="home-note">다른 계좌가 없습니다. 계좌를 먼저 등록해 주세요.</p>)}
              <div className="row-actions">
                <button type="submit" disabled={!choice}>저장</button>
                <button type="button" className="outline" onClick={() => toggle(key)}>닫기</button>
              </div>
            </fieldset>
          </form>}
        </li>
      })}
    </ul>
    {notice && <p className="home-note" role="status">{notice}</p>}
  </section>
}
