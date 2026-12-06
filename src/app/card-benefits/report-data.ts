import { readDemoFinance, storageKey, type Finance } from '@/lib/local-finance'
import type { Candidate, CardBenefitReport, CatalogCard, ReportWorkspace } from '@/lib/card-catalog'

const errors: Record<string, string> = {
  UNAUTHORIZED: '연결된 세션이 필요합니다.',
  SUPABASE_NOT_CONFIGURED: 'Supabase 연결이 설정되지 않았습니다.',
  CATALOG_SOURCE_UNAVAILABLE: '카드고릴라 카드 목록을 읽지 못했습니다. 잠시 뒤 다시 시도하세요.',
  CATALOG_CARD_NOT_FOUND: '카드 목록에서 카드를 찾지 못했습니다. 목록을 갱신하세요.',
  INVALID_INPUT: '입력값을 확인하세요.',
}
async function api(query: string, body?: unknown) {
  const res = await fetch(
    '/api/card-catalog' + query,
    body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' },
  )
  const value = await res.json().catch(() => ({ error: 'HTTP_' + res.status }))
  if (!res.ok) throw Error(errors[value.error] || '월간 보고서 요청을 처리하지 못했습니다. ' + value.error)
  return value
}

// Sample catalog: invented cards, so the sample never shows figures for a real product.
const sampleCatalog: CatalogCard[] = [
  { card_id: 900001, name: '생활 5% 할인 카드', issuer: 'A카드', kind: 'credit', summary: '생활 편의 영역 5% 할인, 대중교통 10% 할인', annual_fee: '20000', available: true, lastmod: null, extracted: true,
    benefits: [{ category: '생활', rate_bps: 500, label: '생활 편의 5% 할인' }, { category: '교통', rate_bps: 1000, label: '대중교통 10% 할인' }] },
  { card_id: 900002, name: '식비·배달 캐시백 카드', issuer: 'B카드', kind: 'credit', summary: '음식점·배달 7% 캐시백, 마트 3% 캐시백', annual_fee: '15000', available: true, lastmod: null, extracted: true,
    benefits: [{ category: '식비', rate_bps: 700, label: '음식점·배달 7% 캐시백' }, { category: '생활', rate_bps: 300, label: '마트 3% 캐시백' }] },
  { card_id: 900003, name: '올인원 1.2% 캐시백 카드', issuer: 'C카드', kind: 'credit', summary: '국내외 가맹점 1.2% 캐시백', annual_fee: '10000', available: true, lastmod: null, extracted: true,
    benefits: [{ category: null, rate_bps: 120, label: '전 가맹점 1.2% 캐시백' }] },
  { card_id: 900004, name: '교통 체크카드', issuer: 'D은행', kind: 'check', summary: '대중교통 10% 할인, 편의점 5% 할인', annual_fee: '0', available: true, lastmod: null, extracted: true,
    benefits: [{ category: '교통', rate_bps: 1000, label: '대중교통 10% 할인' }] },
  { card_id: 900005, name: '구 생활 카드', issuer: 'E카드', kind: 'credit', summary: '발급 중단', annual_fee: '10000', available: false, lastmod: null, extracted: false, benefits: [] },
]
type ReportDemo = Finance & { benefitCatalog?: CatalogCard[]; benefitCandidates?: Candidate[]; benefitReports?: { month: string; report: CardBenefitReport }[] }
const demoRefreshed = (date: string) => date + 'T00:00:00+09:00'

export async function loadReports(demo: boolean, date: string): Promise<ReportWorkspace> {
  if (!demo) return api('?view=workspace')
  const f = readDemoFinance(localStorage) as ReportDemo
  return { refreshed_at: demoRefreshed(date), catalog: f.benefitCatalog ?? sampleCatalog, candidates: f.benefitCandidates ?? [], reports: f.benefitReports ?? [] }
}

/** Reads the next batch of changed cards; call again while `remaining` is above zero. */
export async function refreshCatalog(demo: boolean, categories: string[]): Promise<{ saved: number; remaining: number; total: number; extracted: boolean }> {
  if (demo) return { saved: 0, remaining: 0, total: sampleCatalog.length, extracted: true }
  return api('', { action: 'refresh', categories })
}

async function demoUpdate(change: (f: ReportDemo) => void) {
  await navigator.locks.request(storageKey, async () => {
    const f = readDemoFinance(localStorage) as ReportDemo
    change(f)
    localStorage.setItem(storageKey, JSON.stringify(f))
  })
}

export async function saveCandidate(demo: boolean, cardId: number, terms: Candidate['terms'] | null) {
  if (!demo) return api('', { action: 'candidate', card_id: cardId, terms })
  await demoUpdate((f) => {
    const rest = (f.benefitCandidates ?? []).filter((c) => c.card_id !== cardId)
    f.benefitCandidates = terms ? [...rest, { card_id: cardId, terms, saved_at: new Date().toISOString() }] : rest
  })
}

/** Saves a finished month's report once and returns the stored snapshot. */
export async function saveReport(demo: boolean, report: CardBenefitReport): Promise<CardBenefitReport> {
  if (!demo) return (await api('', { action: 'report', month: report.month, report })).report
  let stored = report
  await demoUpdate((f) => {
    const list = (f.benefitReports ??= [])
    const found = list.find((r) => r.month === report.month)
    if (found) stored = found.report
    else list.unshift({ month: report.month, report })
  })
  return stored
}
