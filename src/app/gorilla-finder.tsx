'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { GorillaCard, GorillaDetail } from '@/lib/card-gorilla'
import CardImage from './card-image'

type Found = { issuer: { id: number; name: string } | null; issuers: { id: number; name: string }[]; cards: GorillaCard[] }
export const gorillaFailed = '카드고릴라에서 가져오지 못했어요. 직접 입력해 주세요.'
const kindText = { check: '체크', credit: '신용', other: '기타' } as const

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: 'no-store', ...init })
  const body = await res.json().catch(() => ({}))
  if (res.status === 401) throw Error('로그인이 필요합니다.')
  if (res.status === 404 && body.error === 'GORILLA_CARD_NOT_FOUND') throw Error('카드고릴라에 없는 카드 번호예요.')
  if (!res.ok) throw Error(gorillaFailed)
  return body as T
}

/** One card's details; `fresh` asks CardGorilla again instead of the day-old copy. */
export const gorillaDetail = (id: number, fresh = false) =>
  call<{ card: GorillaDetail }>('/api/card-gorilla?id=' + id + (fresh ? '&fresh=1' : '')).then((r) => r.card)

/** Links a card to a CardGorilla card (null clears it) and returns the saved image link. */
export const linkGorilla = (cardId: string, card: Pick<GorillaCard, 'id' | 'image_url'> | null, fresh = false) =>
  call<{ gorilla_id: number | null; image_url: string | null; card: GorillaDetail | null }>('/api/card-gorilla', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ card_id: cardId, gorilla_id: card?.id ?? null, image_url: card?.image_url ?? null, fresh }),
  })

export const gorillaPage = (id: number) => 'https://www.card-gorilla.com/card/detail/' + id

/** Finds the same card on CardGorilla by name: the issuer comes from the name (or the select), then its cards are ranked. */
export default function GorillaFinder({ initialQuery, kind, picked, busy, onPick }: {
  initialQuery: string
  kind: 'check' | 'credit' | null
  picked?: number | null
  busy?: boolean
  onPick: (card: GorillaCard) => void
}) {
  const [query, setQuery] = useState(initialQuery)
  const [issuer, setIssuer] = useState<number | null>(null)
  const [found, setFound] = useState<Found | null>(null)
  const [issuers, setIssuers] = useState<Found['issuers']>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const asked = useRef(false)

  const search = useCallback(async (q: string, chosen: number | null) => {
    if (!q.trim()) return
    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams({ q: q.trim() })
      if (kind) params.set('kind', kind)
      if (chosen) params.set('issuer', String(chosen))
      const result = await call<Found>('/api/card-gorilla?' + params)
      setFound(result)
      setIssuers(result.issuers)
      if (!chosen && result.issuer) setIssuer(result.issuer.id)
    } catch (e) {
      setFound(null)
      setError(e instanceof Error ? e.message : gorillaFailed)
    } finally {
      setLoading(false)
    }
  }, [kind])

  useEffect(() => {
    if (asked.current || !initialQuery.trim()) return
    asked.current = true
    // One search for the card's own name when the finder opens.
    void search(initialQuery, null)
  }, [initialQuery, search])

  // Not a <form>: the finder sits inside the card form, so Enter searches here instead of saving the card.
  const submit = () => void search(query, issuer)

  return (
    <div className="gf" aria-busy={loading}>
      <div className="gf-form" role="search">
        <label>
          카드 이름 또는 카드고릴라 주소
          <input value={query} maxLength={100} onChange={(e) => setQuery(e.target.value)} placeholder="예: 신한카드 Mr.Life"
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); submit() } }} />
        </label>
        <label>
          카드사
          <select value={issuer ?? ''} onChange={(e) => setIssuer(e.target.value ? Number(e.target.value) : null)}>
            <option value="">이름에서 찾기</option>
            {issuers.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </select>
        </label>
        <button type="button" disabled={loading || !query.trim()} onClick={submit}>
          {loading ? '찾는 중' : '찾기'}
        </button>
      </div>
      {error && <p role="alert" className="gf-message">{error}</p>}
      {found && !found.cards.length && (
        <p className="gf-message">
          {found.issuer
            ? found.issuer.name + '에서 비슷한 카드를 찾지 못했어요. 이름을 줄이거나 카드사를 바꿔 보세요.'
            : '이름에서 카드사를 알지 못했어요. 카드사를 골라 주세요.'}{' '}
          카드고릴라 카드 주소(card-gorilla.com/card/detail/번호)를 붙여 넣어도 돼요.
        </p>
      )}
      {!!found?.cards.length && (
        <ul className="gf-results" aria-label="카드고릴라 카드 후보">
          {found.cards.map((c) => (
            <li key={c.id}>
              <button type="button" aria-pressed={picked === c.id} disabled={busy} onClick={() => onPick(c)}>
                <CardImage src={c.image_url} name={c.name} size="sm" />
                <span>
                  <b>{c.name}</b>
                  <small>
                    {c.issuer} · {kindText[c.kind]}
                    {c.discontinued && ' · 단종'}
                  </small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <small className="gf-source">카드 정보와 이미지는 카드고릴라에서 그때그때 읽어 와요. 고른 카드 한 장만 자세히 읽어요.</small>
    </div>
  )
}
