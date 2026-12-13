// Server only: reads CardGorilla one issuer list or one card at a time, the same requests its public issuer page
// (/team/detail/{issuer}) and card page (/card/detail/{id}) make. Its robots.txt allows both pages and disallows the
// search pages, so the search endpoints are not used. Responses are kept in Next's data cache for a day, so asking for
// the same issuer or card again does not reach CardGorilla. Requests carry no user data: no cookies, no names.
import { revalidateTag } from 'next/cache'
import { issuerAliases, parseCardDetail, parseCardList, parseIssuers, type GorillaIssuer } from './card-gorilla'

const api = 'https://api.card-gorilla.com:8080/v1'
const headers = { 'User-Agent': 'Mozilla/5.0 (compatible; personal-finance-app/1.0; single card lookup)', Accept: 'application/json' }
const day = 86400

export class SourceError extends Error {}

async function read(path: string, tag: string, fresh = false): Promise<unknown> {
  let res: Response
  try {
    res = await fetch(api + path, {
      headers,
      signal: AbortSignal.timeout(12000),
      ...(fresh ? { cache: 'no-store' as const } : { next: { revalidate: day, tags: [tag] } }),
    })
  } catch {
    throw new SourceError('UNREACHABLE')
  }
  if (res.status === 404) return null
  if (!res.ok) throw new SourceError('STATUS_' + res.status)
  try {
    return await res.json()
  } catch {
    throw new SourceError('NOT_JSON')
  }
}

// Issuers that card_corps leaves out (it lists only the ten card companies) but whose cards CardGorilla files under
// their own issuer number, mostly banks with check cards. A missing one only means the user picks it or pastes a link.
const banks: [number, string, string][] = [
  [13, '케이뱅크', 'kbank'], [14, '카카오뱅크', 'kakaobank'], [47, '토스뱅크', 'tossbank'], [53, '토스', ''],
  [6, '씨티카드', 'citi'], [11, 'SC제일은행', ''], [15, '우체국', 'epost'], [19, 'iM뱅크', 'imbank'], [20, 'BNK부산은행', 'busanbank'],
  [63, 'BNK경남은행', ''], [22, 'MG새마을금고', ''], [24, 'Sh수협은행', 'suhyup'], [25, '광주은행', 'kjbank'], [27, '신협', ''],
  [29, '전북은행', 'jbbank'], [30, '제주은행', 'jejubank'], [21, 'KDB산업은행', ''], [23, 'SBI저축은행', ''], [33, '미래에셋증권', 'miraeasset'],
  [35, 'KB증권', ''], [59, '현대백화점', ''],
]

export async function issuers(): Promise<GorillaIssuer[]> {
  const listed = parseIssuers(await read('/card_corps', 'card-gorilla:corps'))
  const known = new Set(listed.map((i) => i.id))
  return [...listed, ...banks.filter(([id]) => !known.has(id)).map(([id, name, en]) => ({ id, name, aliases: issuerAliases(name, en) }))]
}

/** Every card CardGorilla files under one issuer, discontinued ones included. */
export async function issuerCards(issuer: number) {
  return parseCardList(await read('/cards?p=1&perPage=400&corp=' + issuer, 'card-gorilla:issuer:' + issuer))
}

/** One card's details; `fresh` skips the cache (the reload button) and refills it on the next read. */
export async function cardDetail(id: number, fresh = false) {
  const json = await read('/cards/' + id, 'card-gorilla:card:' + id, fresh)
  if (fresh) revalidateTag('card-gorilla:card:' + id, { expire: 0 })
  if (json === null) return null
  const detail = parseCardDetail(json)
  if (!detail) throw new SourceError('UNEXPECTED_SHAPE')
  return detail
}
