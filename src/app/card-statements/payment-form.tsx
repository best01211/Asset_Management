import { useState } from 'react'
import { available, remaining, won, type Workspace, type Statement } from '@/lib/card-statements'
import { today } from '@/lib/local-finance'
import type { Action } from './data'
import MoneyInput from '../money-input'
export function PaymentForm({
  s,
  data,
  save,
}: {
  s: Statement
  data: Workspace
  save: (a: Action) => Promise<void>
}) {
  const candidates = data.payments.filter(
    (p) => p.card_id === s.card_id && (available(p) > 0n || p.links[s.id]),
  )
  const [id, select] = useState(candidates[0]?.id || 'manual'),
    p = candidates.find((r) => r.id === id)
  const [request] = useState(() => crypto.randomUUID())
  const [value, setValue] = useState(''),
    [error, fail] = useState(''),
    [busy, wait] = useState(false)
  const old = BigInt(p?.links[s.id] || 0),
    limit = remaining(s) + old,
    capacity = p ? available(p) + old : limit
  const suggested = capacity < limit ? capacity : limit
  const amount = value || suggested.toString()
  const name = (id: string) => data.accounts.find((a) => a.id === id)?.name || '계좌'
  return (
    <form
      className="cs-fields"
      onSubmit={async (e) => {
        e.preventDefault()
        const f = new FormData(e.currentTarget)
        wait(true)
        fail('')
        try {
          if (
            !/^\d{1,18}$/.test(amount) ||
            BigInt(amount) > limit ||
            BigInt(amount) > capacity ||
            BigInt(amount) <= 0n
          )
            throw Error('연결 가능한 금액을 확인하세요.')
          const action: Action = p
            ? { action: 'allocate', id: s.id, payment: p.id, amount }
            : {
                action: 'manual',
                id: s.id,
                bank: String(f.get('bank')),
                withdrawn: String(f.get('withdrawn') || amount),
                at: String(f.get('date')) + 'T00:00:00+09:00',
                method: String(f.get('method')),
                memo: String(f.get('memo')),
                evidence: String(f.get('evidence')),
                amount,
                request,
              }
          if (
            action.action === 'manual' &&
            candidates.some(
              (c) =>
                c.date === action.at.slice(0, 10) &&
                c.bank === action.bank &&
                BigInt(c.amount) === BigInt(action.withdrawn),
            )
          )
            throw Error('동일 출금 후보가 있습니다. 기존 거래를 선택하세요.')
          await save(action)
        } catch (e) {
          fail(e instanceof Error ? e.message : '저장 실패')
        } finally {
          wait(false)
        }
      }}
    >
      <label className="cs-wide">
        연결할 출금 거래
        <select
          value={id}
          onChange={(e) => {
            select(e.target.value)
            setValue('')
          }}
        >
          {candidates.map((c) => (
            <option key={c.id} value={c.id}>
              {c.date} · {name(c.bank)} · {won(c.amount)} {c.links[s.id] ? '(연결됨)' : ''}
            </option>
          ))}
          <option value="manual">수동 납부 등록</option>
        </select>
      </label>
      {p ? (
        <p className="cs-wide">
          카드대금 출금 · {p.date} · {name(p.bank)} · 배정 전 잔액 {won(available(p))}
        </p>
      ) : (
        <>
          <label>
            출금 계좌
            <select name="bank" required defaultValue={s.bank_id || ''}>
              <option value="">선택</option>
              {data.accounts
                .filter((a) => a.kind === 'asset')
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
            </select>
          </label>
          <label>
            납부일
            <input type="date" name="date" max={today()} defaultValue={today()} required />
          </label>
          <label>
            실제 출금액 (연결 금액과 같으면 생략)
            <MoneyInput name="withdrawn" pattern="[0-9]{1,18}" />
          </label>
          <label>
            납부 방법
            <select name="method">
              <option>자동이체</option>
              <option>선결제</option>
              <option>계좌이체</option>
            </select>
          </label>
          <label>
            확인 근거
            <input name="evidence" required maxLength={200} />
          </label>
          <label>
            메모
            <input name="memo" maxLength={200} />
          </label>
        </>
      )}
      <label>
        연결 금액
        <MoneyInput
          required
          pattern="[0-9]{1,18}"
          value={amount}
          onChange={(e) => setValue(e.target.value)}
        />
      </label>
      <p className="cs-wide">
        연결 후 남은 납부액 {/^\d+$/.test(amount) ? won(limit - BigInt(amount)) : '—'}
      </p>
      <button disabled={busy}>확인 후 {p ? '연결' : '납부 기록'}</button>
      {p && old > 0n && (
        <button
          type="button"
          disabled={busy}
          className="outline"
          onClick={async () => {
            wait(true)
            try {
              await save({ action: 'allocate', id: s.id, payment: p.id, amount: '0' })
            } catch (e) {
              fail(String(e))
            } finally {
              wait(false)
            }
          }}
        >
          명세서 연결 해제
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </form>
  )
}
