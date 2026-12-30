import { readDemoFinance, storageKey, type Finance } from '@/lib/local-finance'
import { monthOffset, type BenefitTerms, type BenefitWorkspace, type PerformanceOverride } from '@/lib/card-benefits'

const errors: Record<string, string> = {
  UNAUTHORIZED: '연결된 세션이 필요합니다.',
  SUPABASE_NOT_CONFIGURED: 'Supabase 연결이 설정되지 않았습니다.',
  BENEFIT_CARD_NOT_FOUND: '사용할 수 있는 카드 계좌를 확인하세요.',
  BENEFIT_CATEGORY_NOT_FOUND: '업종을 다시 선택하세요.',
  CARD_BENEFIT_REQUEST_CONFLICT: '같은 요청이 다른 내용으로 저장됐습니다. 화면을 새로고침하세요.',
  CARD_PURCHASE_NOT_FOUND: '신용카드 결제를 찾지 못했습니다.',
  INVALID_INPUT: '입력값을 확인하세요.',
}
async function api(query: string, body?: unknown) {
  const res = await fetch(
    '/api/card-benefits' + query,
    body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' },
  )
  const value = await res.json()
  if (!res.ok) throw Error(errors[value.error] || '카드 혜택 요청을 처리하지 못했습니다. ' + value.error)
  return value
}

const sampleCards = [
  { id: 'demo-card-online', name: '온라인 쇼핑 카드' },
  { id: 'demo-card-basic', name: '기본 적립 카드' },
]
const nextMonthNumber = (date: string) => (Number(date.slice(5, 7)) % 12) + 1
export function demoBenefitTerms(date: string): BenefitTerms[] {
  const base = { version: 1, effective_from: date.slice(0, 4) + '-01-01', effective_until: null, excluded: [] }
  return [
    {
      ...base,
      card_id: 'card',
      source: '샘플 상품설명서 2026.01',
      annual_fee: '20000',
      fee_month: nextMonthNumber(date),
      tiers: [
        { min_prior: '300000', cap: '10000' },
        { min_prior: '600000', cap: '20000' },
      ],
      rules: [
        { label: '식비 할인', category_ids: ['food-1'], rate_bps: 500, min_purchase: '10000', cap: '6000' },
        { label: '교통 할인', category_ids: ['transport-1'], rate_bps: 1000, min_purchase: '0', cap: '5000' },
        { label: '기본 적립', category_ids: [], rate_bps: 50, min_purchase: '0', cap: null },
      ],
    },
    {
      ...base,
      card_id: 'demo-card-online',
      source: '샘플 온라인 카드 약관',
      annual_fee: '15000',
      fee_month: 6,
      tiers: [{ min_prior: '0', cap: '15000' }],
      rules: [
        { label: '생활용품 할인', category_ids: ['living-1'], rate_bps: 700, min_purchase: '20000', cap: null },
        { label: '편의점', category_ids: [], merchants: ['CU', 'GS25', '이마트24'], rate_bps: 0, flat: '1000', min_purchase: '10000', cap: null, per_day: 1, per_month: 5 },
        { label: '카페', category_ids: [], merchants: ['스타벅스', '이디야'], rate_bps: 2000, max_benefit: '4000', min_purchase: '10000', cap: null },
      ],
      notes: ['간편결제 추가 적립은 결제 수단을 알 수 없어 뺐어요.'],
    },
    {
      ...base,
      card_id: 'demo-card-basic',
      source: '샘플 적립 카드 약관',
      annual_fee: '0',
      fee_month: null,
      tiers: [{ min_prior: '0', cap: null }],
      rules: [{ label: '전 가맹점 적립', category_ids: [], rate_bps: 100, min_purchase: '0', cap: null }],
    },
  ]
}
const demoOverrides = (date: string): PerformanceOverride[] => [
  { card_id: 'card', month: monthOffset(date.slice(0, 7), -1), amount: '420000', source: '샘플 카드사 앱' },
]
type BenefitDemo = Finance & { benefitTerms?: BenefitTerms[]; benefitOverrides?: PerformanceOverride[]; benefitOverseas?: string[] }

export function demoWorkspace(f: BenefitDemo, date: string): BenefitWorkspace {
  const cards = [...f.accounts.filter((a) => a.kind === 'credit').map((a) => ({ id: a.id, name: a.name })), ...sampleCards]
  const ids = new Set(cards.map((c) => c.id))
  const installments = new Set((f.installmentPlans ?? []).map((p) => p.purchase_id))
  const overseas = new Set(f.benefitOverseas ?? [])
  const approved = f.purchases.filter((p) => p.status === 'approved')
  const spending = new Map<string, bigint>()
  for (const p of approved) {
    const key = p.date.slice(0, 7) + '|' + p.categoryId
    spending.set(key, (spending.get(key) ?? 0n) + BigInt(p.amount))
  }
  return {
    cards,
    categories: f.categories.map((c) => ({ id: c.id, name: c.name })),
    terms: f.benefitTerms ?? demoBenefitTerms(date),
    lines: approved
      .filter((p) => ids.has(p.accountId))
      .map((p) => ({
        tx: p.id,
        card_id: p.accountId,
        date: p.date,
        merchant: p.merchant,
        category_id: p.categoryId,
        amount: String(p.amount),
        installment: installments.has(p.id),
        overseas: overseas.has(p.id),
      })),
    spending: [...spending].map(([key, amount]) => ({ month: key.split('|')[0], category_id: key.split('|')[1], amount: String(amount) })),
    statements: (f.statements ?? [])
      .filter((s) => s.stage === 'confirmed')
      .map((s) => ({ id: s.id, card_id: s.card_id, month: s.month, start: s.start || null, end: s.end || null, benefit: s.benefit ?? null })),
    overrides: f.benefitOverrides ?? demoOverrides(date),
    ledger_start: f.ledgerStartsOn ?? null,
  }
}

export async function load(demo: boolean, month: string, date: string): Promise<BenefitWorkspace> {
  if (!demo) return api('?view=workspace&month=' + month)
  return demoWorkspace(readDemoFinance(localStorage) as BenefitDemo, date)
}

export type TermsInput = Omit<BenefitTerms, 'version' | 'created_at'> & { request_id: string }
export async function saveTerms(demo: boolean, terms: TermsInput, date: string): Promise<number> {
  if (!demo) return (await api('', { action: 'terms', terms })).version
  let version = 0
  await navigator.locks.request(storageKey, async () => {
    const f = readDemoFinance(localStorage) as BenefitDemo
    const list = (f.benefitTerms ??= demoBenefitTerms(date))
    const { request_id: _request, ...rest } = terms
    void _request
    version = list.filter((t) => t.card_id === terms.card_id).reduce((v, t) => Math.max(v, t.version), 0) + 1
    list.push({ ...rest, source: rest.source.trim(), version, created_at: new Date().toISOString() })
    localStorage.setItem(storageKey, JSON.stringify(f))
  })
  return version
}

export async function savePerformance(demo: boolean, card: string, month: string, amount: string | null, source: string, date: string) {
  if (!demo) return api('', { action: 'performance', card_id: card, month, amount_minor: amount, source })
  await navigator.locks.request(storageKey, async () => {
    const f = readDemoFinance(localStorage) as BenefitDemo
    const list = (f.benefitOverrides ??= demoOverrides(date)).filter((o) => !(o.card_id === card && o.month === month))
    if (amount !== null) list.push({ card_id: card, month, amount, source: source.trim() })
    f.benefitOverrides = list
    localStorage.setItem(storageKey, JSON.stringify(f))
  })
}

// Marks a card purchase as paid overseas; rules that exclude overseas payments then skip it.
export async function setOverseas(demo: boolean, tx: string, overseas: boolean) {
  if (!demo) return api('', { action: 'overseas', transaction_id: tx, overseas })
  await navigator.locks.request(storageKey, async () => {
    const f = readDemoFinance(localStorage) as BenefitDemo
    f.benefitOverseas = [...(f.benefitOverseas ?? []).filter((id) => id !== tx), ...(overseas ? [tx] : [])]
    localStorage.setItem(storageKey, JSON.stringify(f))
  })
}
