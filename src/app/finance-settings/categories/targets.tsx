'use client'

import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'

type Target = { id: string; name: string; sort_order: number; is_default: boolean }
type Edit = { id: string | null; name: string; sort_order: number }
const errors: Record<string, string> = {
  TARGET_NAME_EXISTS: '이미 있는 대상 이름입니다.',
  TARGET_LIMIT: '대상은 30개까지 만들 수 있습니다.',
  TARGET_PROTECTED: '기본 대상은 지울 수 없습니다.',
  TARGET_NOT_FOUND: '대상을 다시 불러와 주세요.',
  INVALID_INPUT: '이름은 24자까지 쓸 수 있습니다.',
}

/** Who spending was for: one per transaction, kept apart from free tags. The default target cannot be deleted. */
export default function TargetManager({ search, onBusy }: { search: string; onBusy: (busy: boolean) => void }) {
  const [targets, setTargets] = useState<Target[] | null>(null)
  const [edit, setEdit] = useState<Edit | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/spending-targets', { signal: controller.signal, cache: 'no-store' }).then(async (response) => {
      if (!response.ok) throw new Error()
      const result: { targets: Target[] } = await response.json()
      if (!controller.signal.aborted) setTargets(result.targets)
    }).catch(() => { if (!controller.signal.aborted) setError('대상을 불러오지 못했습니다.') })
    return () => controller.abort()
  }, [])

  async function send(request: Promise<Response>, message: string) {
    setSaving(true); onBusy(true); setNotice('')
    try {
      const response = await request
      const result = await response.json()
      if (!response.ok) { setNotice(errors[result.error] ?? '저장하지 못했습니다.'); return }
      setTargets(result.targets)
      setEdit(null)
      setNotice(message)
    } catch { setNotice('저장 결과를 확인하지 못했습니다.') }
    finally { setSaving(false); onBusy(false) }
  }

  function save(event: FormEvent) {
    event.preventDefault()
    if (!edit || saving) return
    void send(fetch('/api/spending-targets', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(edit),
    }), edit.id ? '대상을 고쳤습니다.' : '대상을 추가했습니다.')
  }

  function remove(target: Target) {
    if (saving || !window.confirm(target.name + ' 대상을 지우면 이 대상으로 고른 거래는 기본 대상으로 돌아갑니다. 지우시겠습니까?')) return
    void send(fetch('/api/spending-targets?' + new URLSearchParams({ id: target.id }), { method: 'DELETE' }), '대상을 지웠습니다.')
  }

  const needle = search.trim().toLocaleLowerCase('ko')
  const visible = (targets ?? []).filter((item) => !needle || item.name.toLocaleLowerCase('ko').includes(needle))
  const nextOrder = Math.min(1_000_000, Math.max(0, ...(targets ?? []).map((item) => item.sort_order)) + 10)

  return <>
    <section className="panel" aria-labelledby="target-list-title">
      <div className="section-heading"><h2 id="target-list-title">대상</h2>
        <button type="button" disabled={saving || !targets} onClick={() => { setNotice(''); setEdit({ id: null, name: '', sort_order: nextOrder }) }}>대상 추가</button></div>
      <p className="recovery-message">거래마다 누구를 위해 쓴 돈인지 하나씩 고르고, 보고서에서 대상별로 합쳐 봐요.</p>
      {error ? <p role="alert">{error}</p> : !targets ? <p role="status">대상을 불러오는 중입니다.</p> :
        <ul className="summary-list">{visible.map((item) => <li key={item.id}>
          <div><strong>{item.name}</strong>{item.is_default && <small>기본 · 대상을 고르지 않은 거래</small>}</div>
          <button type="button" className="outline" disabled={saving} aria-label={item.name + ' 대상 수정'}
            onClick={() => { setNotice(''); setEdit({ id: item.id, name: item.name, sort_order: item.sort_order }) }}>수정</button>
        </li>)}</ul>}
      {needle && targets && !visible.length && <p className="recovery-message">검색 결과가 없습니다.</p>}
      <p className="category-catalog-notice" role="status">{notice}</p>
    </section>
    {edit && <section className="panel" aria-labelledby="target-edit-title">
      <h2 id="target-edit-title">{edit.id ? '대상 수정' : '대상 추가'}</h2>
      <form onSubmit={save}>
        <label>대상 이름<input required maxLength={24} value={edit.name} disabled={saving}
          onChange={(event) => setEdit({ ...edit, name: event.target.value })} /></label>
        <label>표시 순서<input type="number" min={0} max={1000000} step="1" required value={edit.sort_order} disabled={saving}
          onChange={(event) => setEdit({ ...edit, sort_order: event.target.valueAsNumber || 0 })} /></label>
        <div className="row-actions">
          <button type="submit" disabled={saving || !edit.name.trim()}>저장</button>
          <button type="button" className="outline" disabled={saving} onClick={() => setEdit(null)}>닫기</button>
          {edit.id && !targets?.find((item) => item.id === edit.id)?.is_default && <button type="button" className="outline" disabled={saving}
            onClick={() => { const found = targets?.find((item) => item.id === edit.id); if (found) remove(found) }}>삭제</button>}
        </div>
      </form>
    </section>}
  </>
}
