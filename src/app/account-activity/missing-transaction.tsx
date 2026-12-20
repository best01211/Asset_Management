'use client'

import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { missingGuess, seoulInput } from '@/lib/account-activity'
import type { ActivityAccount, BankBalanceCheck } from '@/lib/account-activity'
import type { CategoryOption } from '@/lib/category-catalog'
import { formatSeoulTime, formatWon } from '@/lib/format-finance'
import CategoryPicker from '../category-picker'
import MoneyInput from '../money-input'

type Direction = 'expense' | 'income'

const errors: Record<string, string> = {
  INVALID_INPUT: '이름·금액·시각을 확인해 주세요. 미래 시각은 쓸 수 없어요.',
  MOVEMENT_REQUEST_CONFLICT: '이미 다른 내용으로 저장한 요청이에요. 창을 닫고 다시 열어 주세요.',
  INCOME_REQUEST_CONFLICT: '이미 다른 내용으로 저장한 요청이에요. 창을 닫고 다시 열어 주세요.',
  ACCOUNT_CATEGORY_MISMATCH: '이 계좌나 카테고리는 지출에 쓸 수 없어요.',
  INCOME_ACCOUNT_INVALID: '이 계좌로는 수입을 받을 수 없어요.',
  INCOME_CATEGORY_INVALID: '이 카테고리는 수입에 쓸 수 없어요.',
  INCOME_CATEGORY_DIVIDEND: '배당은 투자 화면에서 기록해 주세요.',
  MISSING_EXPENSE_NOT_CONFIRMED: '저장했지만 확정하지 못했어요. 거래 검토에서 확정해 주세요.',
}

/** Enters a transaction the bank saw but the ledger is missing, filled in from the balance difference. */
export default function MissingTransaction({ check, accounts, expenseCategories, incomeCategories, onClose, onSaved }: {
  check: BankBalanceCheck; accounts: ActivityAccount[]; expenseCategories: CategoryOption[]; incomeCategories: CategoryOption[]
  onClose: () => void; onSaved: (message: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const guess = missingGuess(check)
  const [direction, setDirection] = useState<Direction>(guess.direction)
  const [name, setName] = useState('')
  const [amount, setAmount] = useState(guess.amount)
  const [account, setAccount] = useState(check.account_id)
  const [at, setAt] = useState(guess.at)
  const [category, setCategory] = useState('')
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [max] = useState(() => seoulInput(Date.now()))
  // One key per filled-in request, so a repeated click records the transaction once.
  const request = useRef<{ fingerprint: string; id: string; approval: string } | null>(null)
  const choices = accounts.filter((item) => item.active && item.kind === 'asset' || item.id === check.account_id)
  const categories = direction === 'expense' ? expenseCategories : incomeCategories
  const word = direction === 'expense' ? '지출' : '입금'

  useEffect(() => { dialog.current?.showModal() }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const when = at + ':00+09:00'
    if (!at || Date.parse(when) > Date.now()) { setMessage(errors.INVALID_INPUT); return }
    if (!category) { setMessage('카테고리를 골라 주세요.'); return }
    const body = { kind: direction === 'expense' ? 'missing_expense' : 'missing_income', name: name.trim(), amount_minor: amount,
      account_id: account, category_id: category, at: when }
    const fingerprint = JSON.stringify(body)
    if (request.current?.fingerprint !== fingerprint) {
      request.current = { fingerprint, id: crypto.randomUUID(), approval: crypto.randomUUID() }
    }
    setSaving(true)
    setMessage('')
    try {
      const response = await fetch('/api/account-activity', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, request_id: request.current.id, approval_key: request.current.approval }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) {
        setMessage(errors[result.error] ?? word + '을 저장하지 못했어요. 같은 내용으로 다시 시도해 주세요.')
        if (result.error === 'MISSING_EXPENSE_NOT_CONFIRMED') onSaved(errors.MISSING_EXPENSE_NOT_CONFIRMED)
        return
      }
      onSaved('빠진 ' + word + ' ' + formatWon(amount) + '을 기록했어요. 잔액 차이를 다시 계산했어요.')
    } catch {
      setMessage(word + '을 저장했는지 확인하지 못했어요. 같은 내용으로 다시 시도해 주세요.')
    } finally { setSaving(false) }
  }

  return <dialog ref={dialog} className="reconcile-dialog" aria-labelledby="missing-title" onCancel={(event) => {
    event.preventDefault()
    if (!saving) onClose()
  }}>
    <form onSubmit={submit} data-saving={saving}>
      <h2 id="missing-title">빠진 거래 추가</h2>
      <p className="reconcile-summary">{check.account_name} · 은행 {formatWon(check.reported_minor)} · 원장 {check.ledger_minor && formatWon(check.ledger_minor)}
        <strong> 차이 {check.difference_minor && formatWon(check.difference_minor)}</strong></p>
      <div className="reconcile-kind" role="radiogroup" aria-label="종류">
        {(['expense', 'income'] as const).map((value) => <label key={value} data-checked={direction === value}>
          <input type="radio" name="direction" value={value} checked={direction === value} disabled={saving}
            onChange={() => { setDirection(value); setCategory('') }} />{value === 'expense' ? '지출 (출금)' : '입금'}</label>)}
      </div>
      <div className="reconcile-fields">
        <label>{direction === 'expense' ? '사용처' : '입금처 (선택)'}<input value={name} required={direction === 'expense'} maxLength={100}
          disabled={saving} placeholder={direction === 'expense' ? '예: 배달의민족' : '예: 환급'} onChange={(event) => setName(event.target.value)} /></label>
        <label>금액 (원)<MoneyInput value={amount} pattern="[1-9][0-9]{0,15}" required disabled={saving}
          onChange={(event) => setAmount(event.target.value)} /></label>
        <label>계좌<select value={account} required disabled={saving} onChange={(event) => setAccount(event.target.value)}>
          {choices.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>시각 (한국 시간)<input type="datetime-local" value={at} max={max} required disabled={saving}
          onChange={(event) => setAt(event.target.value)} />
          <small>차이가 처음 난 알림 {formatSeoulTime(guess.first)} 바로 앞</small></label>
      </div>
      <CategoryPicker key={direction} label={direction === 'expense' ? '지출 분류' : '수입 분류'} items={categories}
        value={category} onChange={setCategory} required disabled={saving} />
      {message && <p className="reconcile-error" role="alert">{message}</p>}
      <div className="row-actions">
        <button type="submit" disabled={saving || !categories.length}>{saving ? '저장 중' : word + ' 저장'}</button>
        <button type="button" className="outline" disabled={saving} onClick={onClose}>취소</button>
      </div>
    </form>
  </dialog>
}
