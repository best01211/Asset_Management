'use client'

import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { formatSeoulTime } from '@/lib/format-finance'
import { readDemoFinance, storageKey } from '@/lib/local-finance'
import { formatMinor, isPurchase, kindLabels, retimableKinds } from '@/lib/transaction-history'
import type { Annotation, HistoryDetails, HistoryRow, SpendingTarget } from '@/lib/transaction-history'
import { canLeaveDraft, useUnsavedDraft } from './draft'
import CategoryMoveForm from './category-move-form'
import CardChangeForm from './card-change-form'
import RetimeForm from './retime-form'

const auditLabels: Record<string, string> = {
  transaction_annotation_saved: '메모·태그 저장',
  transaction_category_changed: '카테고리 이동',
  transaction_target_changed: '대상 변경',
  transaction_merchant_renamed: '표시 이름 변경',
  transaction_tags_updated: '연결된 태그 변경',
  purchase_refund: '환불 기록',
  purchase_reversal: '정정 기록',
  transfer_reversal: '이체 정정',
  transaction_retimed: '시각 정정',
  approved: '승인', approve: '승인', confirmed: '확정',
}
const transferErrors: Record<string, string> = {
  TRANSFER_ALREADY_REVERSED: '이미 정정한 이체예요. 목록을 새로 고쳐 주세요.',
  TRANSFER_HAS_FEE: '수수료가 붙은 이체는 여기서 정정할 수 없어요.',
  TRANSFER_LINKED_TO_GOAL: '목표 저축으로 옮긴 이체예요. 목표 저축 화면에서 정리해 주세요.',
  ORIGINAL_TRANSFER_NOT_FOUND: '정정할 이체를 찾지 못했어요.',
  CARD_PAYMENT_ON_STATEMENT: '카드 명세서에 반영한 대금이에요. 카드 명세서 화면에서 먼저 빼 주세요.',
}
const displayDate = (date: string) => date.length === 10 ? date : formatSeoulTime(date)

export default function HistoryDetail({ row, annotation, annotations, revision, demo, targets, notice, onSave, onCategoryChange, onRetimed, onClose }: {
  row: HistoryRow; annotation?: Annotation; annotations: boolean; revision: number; demo: boolean; targets: SpendingTarget[]
  /** A message to show when the detail opens, such as the result of the step that opened it. */
  notice?: string
  onSave: (annotation: Annotation) => void; onCategoryChange: () => void
  /** The transaction moved to a new time: the new transaction replaces this one. */
  onRetimed: (id: string, message: string) => void; onClose: () => void
}) {
  const [detail, setDetail] = useState<HistoryDetails | null>(null)
  const [detailError, setDetailError] = useState(false)
  const [receipts, setReceipts] = useState<string[] | null>(null)
  const [receiptFailed, setReceiptFailed] = useState(false)
  const [editing, setEditing] = useState(false)
  const [moving, setMoving] = useState(false)
  const [changingCard, setChangingCard] = useState(false)
  const [reversing, setReversing] = useState(false)
  const [retiming, setRetiming] = useState(false)
  const [reason, setReason] = useState('같은 이체가 두 번 기록됨')
  const [tagOptions, setTagOptions] = useState<string[]>([])
  const [memo, setMemo] = useState(annotation?.memo ?? '')
  const [tags, setTags] = useState(annotation?.tags.join(', ') ?? '')
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState(notice ?? '')
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState(row.name)
  const [target, setTarget] = useState(row.target?.id ?? '')
  const dirty = editing && (memo !== (annotation?.memo ?? '') || tags !== (annotation?.tags.join(', ') ?? ''))
    || renaming && name.trim() !== row.name
  useUnsavedDraft(dirty)

  useEffect(() => {
    if (demo || !editing) return
    const controller = new AbortController()
    fetch('/api/categories?tags=1', { cache: 'no-store', signal: controller.signal })
      .then(async (response) => response.ok ? (await response.json()).tags as { name: string }[] : [])
      .then((items) => { if (!controller.signal.aborted) setTagOptions(items.map((item) => item.name)) })
      .catch(() => { if (!controller.signal.aborted) setTagOptions([]) })
    return () => controller.abort()
  }, [demo, editing])

  useEffect(() => {
    if (demo) return
    const controller = new AbortController()
    fetch('/api/transactions/' + encodeURIComponent(row.id), { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => { if (!response.ok) throw new Error(); return response.json() })
      .then((data) => { if (!controller.signal.aborted) setDetail(data) })
      .catch(() => { if (!controller.signal.aborted) setDetailError(true) })
    return () => controller.abort()
  }, [demo, row.id, revision])

  const attachmentEndpoint = row.pendingId ? '/api/pending-transactions/' + encodeURIComponent(row.pendingId) + '/attachments' : ''
  async function loadReceipts() {
    if (!attachmentEndpoint) return
    setReceiptFailed(false)
    try {
      const response = await fetch(attachmentEndpoint, { cache: 'no-store' })
      if (!response.ok) throw new Error()
      const { files }: { files: { name: string }[] } = await response.json()
      setReceipts(files.map((file) => file.name))
    } catch { setReceiptFailed(true) }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const parsedTags = [...new Set(tags.split(',').map((item) => item.trim()).filter(Boolean))]
    if (parsedTags.length > 10 || parsedTags.some((tag) => [...tag].length > 24)) {
      setMessage('태그는 한 개당 24자, 최대 10개를 사용할 수 있습니다.')
      return
    }
    setSaving(true)
    setMessage('')
    try {
      const version = annotation?.version ?? 0
      let saved: Annotation
      if (demo) {
        const local = readDemoFinance(localStorage)
        if ((local.annotations?.[row.id]?.version ?? 0) !== version) {
          setMessage('메모가 다른 탭에서 변경되었습니다. 작성 내용을 복사한 뒤 다시 열어 주세요.')
          return
        }
        saved = { memo, tags: parsedTags, version: version + 1 }
        localStorage.setItem(storageKey, JSON.stringify({ ...local, annotations: { ...local.annotations, [row.id]: saved } }))
      } else {
        const response = await fetch('/api/transactions/' + encodeURIComponent(row.id), {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ memo, tags: parsedTags, version }),
        })
        if (response.status === 409) {
          setMessage('다른 화면에서 메모가 변경되었습니다. 작성 내용을 복사한 뒤 다시 열어 주세요.')
          return
        }
        if (!response.ok) throw new Error()
        saved = await response.json()
      }
      onSave(saved)
      setEditing(false)
      setMessage('메모와 태그를 저장했습니다.')
    } catch {
      setMessage('메모와 태그를 저장하지 못했습니다.')
    } finally { setSaving(false) }
  }

  async function changeTarget(next: string) {
    const previous = target
    const choice = targets.find((item) => item.id === next)
    if (!choice || next === previous || saving) return
    setTarget(next)
    setSaving(true)
    setMessage('')
    try {
      if (demo) {
        const local = readDemoFinance(localStorage)
        localStorage.setItem(storageKey, JSON.stringify({ ...local, purchases: local.purchases.map((item) => item.id !== row.id ? item
          : { ...item, targetId: choice.isDefault ? undefined : next }) }))
      } else {
        const response = await fetch('/api/transactions/' + encodeURIComponent(row.id) + '/target', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target_id: next }),
        })
        if (!response.ok) throw new Error()
      }
      setMessage('대상을 ' + choice.name + '(으)로 바꿨습니다.')
      onCategoryChange()
    } catch {
      setTarget(previous)
      setMessage('대상을 바꾸지 못했습니다.')
    } finally { setSaving(false) }
  }

  async function reverseTransfer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const text = reason.trim()
    if (saving || !text || text.length > 200) return
    setSaving(true)
    setMessage('')
    const adjustment = row.kind === 'balance_adjustment'
    const what = row.kind === 'card_payment' ? '카드 대금' : adjustment ? '잔액 조정' : '이체'
    try {
      const response = await fetch('/api/account-activity', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'transfer_reversal', original_transfer_id: row.id, reason: text }),
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        setMessage(body.error === 'TRANSFER_ALREADY_REVERSED' && adjustment ? '이미 되돌린 잔액 조정이에요. 목록을 새로 고쳐 주세요.'
          : transferErrors[body.error] ?? what + (adjustment ? '을 되돌리지 못했습니다.' : '를 정정하지 못했습니다.'))
        return
      }
      setReversing(false)
      setMessage(adjustment ? '잔액 조정을 되돌렸어요. 계좌 잔액이 조정 전으로 돌아갔어요.' : body.attached_movements > 0
        ? what + '를 정정했어요. 은행 알림은 이미 기록된 다른 이체에 연결했어요.'
        : body.returned_movements > 0 ? what + '를 정정했어요. 은행 알림은 승인 대기의 입출금 확인으로 돌아갔어요.' : what + '를 정정했어요.')
      onCategoryChange()
    } catch {
      setMessage(what + '를 정정하지 못했습니다.')
    } finally { setSaving(false) }
  }

  async function rename(event: FormEvent<HTMLFormElement> | null, restore = false) {
    event?.preventDefault()
    const next = restore ? '' : name.trim()
    if (saving || [...next].length > 80) return
    setSaving(true)
    setMessage('')
    try {
      if (demo) {
        const local = readDemoFinance(localStorage)
        const names = { ...local.displayNames }
        if (next && next !== (row.postedName ?? row.name)) names[row.id] = next
        else delete names[row.id]
        localStorage.setItem(storageKey, JSON.stringify({ ...local, displayNames: names }))
      } else {
        const response = await fetch('/api/transactions/' + encodeURIComponent(row.id) + '/merchant', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: next }),
        })
        if (!response.ok) throw new Error()
      }
      setRenaming(false)
      setMessage(restore || !next ? '원래 이름으로 되돌렸습니다.' : '표시 이름을 바꿨습니다. 원장에는 원래 이름이 남아 있어요.')
      onCategoryChange()
    } catch {
      setMessage('표시 이름을 바꾸지 못했습니다.')
    } finally { setSaving(false) }
  }

  return <section className="panel transaction-detail" aria-labelledby="transaction-detail-title" data-unsaved={dirty} data-saving={saving}>
    <div className="transaction-list-heading">
      <h2 id="transaction-detail-title">거래 상세</h2>
      <button type="button" className="outline" onClick={onClose} disabled={saving}>닫기</button>
    </div>
    <div className="transaction-detail-value">
      <span>{row.reversed ? '정정됨 · ' : ''}{kindLabels[row.kind] ?? '기타'}
        {row.retimed && <em className="retime-badge">시각 정정 {row.retimed.revision}회</em>}</span>
      <h3>{row.name}</h3>{row.postedName && <small className="transaction-posted-name">원래 이름 · {row.postedName}</small>}<strong>{formatMinor(row.amount, row.currency)}</strong>
    </div>
    <dl className="transaction-fields">
      <dt>거래 일시</dt><dd>{displayDate(row.date)}{row.retimed && <small>고치기 전 · {displayDate(row.retimed.previous)}</small>}</dd>
      <dt>카테고리</dt><dd>{row.categories.map((item) => item.name).join(' · ') || '—'}</dd>
      {row.target && <><dt>대상</dt><dd>{row.targetEditable && targets.length
        ? <select className="transaction-target" aria-label="대상" value={target} disabled={saving} onChange={(event) => void changeTarget(event.target.value)}>
          {targets.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
        : row.target.name}{row.kind === 'purchase_refund' && <small>원래 구매의 대상</small>}</dd></>}
      <dt>계좌·카드</dt><dd>{row.accounts.map((item) => item.name).join(' · ') || '—'}{row.payment && <small>{row.payment}</small>}</dd>
      <dt>원본 출처</dt><dd>{row.source}</dd>
      {!editing && <><dt>메모</dt><dd>{annotation?.memo || '—'}</dd>
        <dt>태그</dt><dd>{annotation?.tags.length ? annotation.tags.join(' · ') : '—'}</dd></>}
    </dl>
    {changingCard && row.card ? <CardChangeForm ids={[row.id]} accountId={row.card.accountId} currentId={row.card.id}
      onClose={() => setChangingCard(false)} onSaved={(text) => {
        setChangingCard(false); setMessage(text); onCategoryChange()
      }} /> : moving && row.categoryAssignments?.length ? <CategoryMoveForm transactionId={row.id} assignments={row.categoryAssignments}
      onClose={() => setMoving(false)} onSaved={() => {
        setMoving(false); setMessage('카테고리를 이동했습니다.'); onCategoryChange()
      }} /> : retiming ? <RetimeForm transactionId={row.id} current={row.date} what={kindLabels[row.kind] ?? '거래'}
      onClose={() => setRetiming(false)} onDone={(result, text) => { setRetiming(false); onRetimed(result.transaction_id, text) }} />
      : reversing ? <form className="transaction-annotation" onSubmit={(event) => void reverseTransfer(event)}>
      {row.kind === 'balance_adjustment'
        ? <p>잔액 조정은 그대로 남기고, 같은 시각에 같은 금액을 되돌리는 기록을 남겨요. 계좌 잔액이 조정 전으로 돌아가요. 한 번만 할 수 있어요.</p>
        : <p>원래 {row.kind === 'card_payment' ? '카드 대금 납부' : '이체'}는 그대로 남기고, 같은 날짜에 같은 금액을 되돌리는 정정 기록을 남겨요. 두 계좌의 잔액이 이 기록 전으로 돌아가요. 한 번만 할 수 있어요.</p>}
      <label>{row.kind === 'balance_adjustment' ? '되돌리는 사유' : '정정 사유'}<input value={reason} maxLength={200} required disabled={saving} onChange={(event) => setReason(event.target.value)} /></label>
      <div className="row-actions"><button type="submit" disabled={saving || !reason.trim()}>{saving ? '처리 중' : row.kind === 'balance_adjustment' ? '되돌리기' : '정정하기'}</button>
        <button type="button" className="outline" disabled={saving} onClick={() => setReversing(false)}>취소</button></div>
    </form> : renaming ? <form className="transaction-annotation" onSubmit={(event) => void rename(event)}>
      <label>표시 이름<input value={name} maxLength={80} required disabled={saving} onChange={(event) => setName(event.target.value)} /></label>
      <p>목록과 보고서에 이 이름으로 보여요. 원장에는 {row.postedName ?? row.name}(으)로 남아 있어요.</p>
      <div className="row-actions"><button type="submit" disabled={saving || !name.trim() || name.trim() === row.name}>{saving ? '저장 중' : '저장'}</button>
        {row.postedName && <button type="button" className="outline" disabled={saving} onClick={() => void rename(null, true)}>원래 이름으로</button>}
        <button type="button" className="outline" disabled={saving} onClick={() => {
          if (canLeaveDraft()) { setRenaming(false); setName(row.name) }
        }}>취소</button></div>
    </form> : editing ? <form className="transaction-annotation" onSubmit={save}>
      <label>메모<textarea maxLength={1000} value={memo} disabled={saving} onChange={(event) => setMemo(event.target.value)} /></label>
      <label>태그<input value={tags} disabled={saving} placeholder="쉼표로 구분" onChange={(event) => setTags(event.target.value)} /></label>
      {tagOptions.length > 0 && <div className="row-actions transaction-tag-options" aria-label="등록된 태그">
        {tagOptions.slice(0, 10).map((tag) => {
          const selectedTags = tags.split(',').map((item) => item.trim()).filter(Boolean)
          const selected = selectedTags.includes(tag)
          return <button type="button" className="outline" key={tag} aria-pressed={selected}
            disabled={saving || !selected && selectedTags.length >= 10}
            onClick={() => setTags((selected ? selectedTags.filter((item) => item !== tag) : [...selectedTags, tag]).join(', '))}>{tag}</button>
        })}
      </div>}
      <div className="row-actions"><button type="submit" disabled={saving || !dirty}>{saving ? '저장 중' : '저장'}</button>
        <button type="button" className="outline" disabled={saving} onClick={() => {
          if (canLeaveDraft()) { setEditing(false); setMessage('') }
        }}>취소</button></div>
    </form> : <div className="transaction-actions">
      {row.targetEditable && <button type="button" className="outline" onClick={() => { setMessage(''); setName(row.name); setRenaming(true) }}>이름 고치기</button>}
      {Boolean(row.categoryAssignments?.length) && <button type="button" className="outline" onClick={() => { setMessage(''); setMoving(true) }}>카테고리 이동</button>}
      {!demo && row.card && <button type="button" className="outline" onClick={() => { setMessage(''); setChangingCard(true) }}>{row.card.id ? '카드 바꾸기' : '카드 정하기'}</button>}
      {annotations && <button className="outline" type="button" onClick={() => {
        setMemo(annotation?.memo ?? ''); setTags(annotation?.tags.join(', ') ?? ''); setMessage(''); setEditing(true)
      }}>메모·태그 수정</button>}
      {!demo && retimableKinds.includes(row.kind) && row.currency === 'KRW' && !row.reversed && row.date.length > 10 &&
        <button type="button" className="outline" onClick={() => { setMessage(''); setRetiming(true) }}>시각 정정</button>}
      {!demo && isPurchase(row.kind) && row.currency === 'KRW' && !row.reversed &&
        <a className="button outline" href={'/account-activity?purchase_id=' + encodeURIComponent(row.id)}>환불·정정</a>}
      {!demo && (row.kind === 'own_transfer' || row.kind === 'card_payment') && row.currency === 'KRW' && !row.reversed &&
        <button type="button" className="outline" onClick={() => { setMessage(''); setReversing(true) }}>정정</button>}
      {!demo && row.kind === 'balance_adjustment' && row.currency === 'KRW' && !row.reversed &&
        <button type="button" className="outline" onClick={() => { setMessage(''); setReversing(true) }}>되돌리기</button>}
      {!demo && row.kind === 'purchase_credit' && row.currency === 'KRW' && !row.reversed &&
        <a className="button outline" href={'/card-installments?purchase_id=' + encodeURIComponent(row.id)}>할부 계획</a>}
    </div>}
    {message && <p className="home-note" role="status">{message}</p>}
    {!annotations && <p className="home-note">메모·태그 저장을 사용할 수 없습니다.</p>}
    {!demo && <div className="transaction-detail-sections">
      {row.retimed && <details><summary>시각 정정 이력</summary>
        {detailError ? <p>시각 정정 이력을 불러오지 못했습니다.</p> : !detail ? <p>불러오는 중입니다.</p> : detail.retimes?.length
          ? <ul>{detail.retimes.map((item) => <li key={item.revision}>{displayDate(item.previous)} → {displayDate(item.next)}
            <small>{item.revision}회차 · {item.reason}</small></li>)}</ul>
          : <p>표시할 시각 정정 이력이 없습니다.</p>}
      </details>}
      <details><summary>연결된 환불·정정 기록</summary>
        {detailError ? <p>연결 기록을 불러오지 못했습니다.</p> : !detail ? <p>불러오는 중입니다.</p> : detail.related.length
          ? <ul>{detail.related.map((item) => <li key={item.id}>{kindLabels[item.kind] ?? '원본 거래'} · {item.name}<small>{displayDate(item.date)}</small></li>)}</ul>
          : <p>연결된 기록이 없습니다.</p>}
      </details>
      <details><summary>변경 이력</summary>
        {detailError ? <p>변경 이력을 불러오지 못했습니다.</p> : !detail ? <p>불러오는 중입니다.</p> : detail.audit.length
          ? <ul>{detail.audit.map((item) => <li key={item.id}>{auditLabels[item.action] ?? kindLabels[item.action] ?? '원장 처리 기록'}<small>{displayDate(item.date)}</small></li>)}</ul>
          : <p>표시할 변경 이력이 없습니다.</p>}
      </details>
      {attachmentEndpoint && <details onToggle={(event) => {
        if (event.currentTarget.open && receipts === null && !receiptFailed) void loadReceipts()
      }}><summary>영수증</summary>
        {receiptFailed ? <button type="button" className="outline" onClick={loadReceipts}>영수증 다시 불러오기</button> :
          receipts === null ? <p>불러오는 중입니다.</p> : receipts.length
          ? <ul>{receipts.map((name, index) => <li key={name}><a href={attachmentEndpoint + '?' + new URLSearchParams({ file: name })}>영수증 {index + 1} 다운로드</a></li>)}</ul>
          : <p>첨부된 영수증이 없습니다.</p>}
      </details>}
    </div>}
  </section>
}
