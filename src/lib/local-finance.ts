import type { RecoveryEvent } from './notification-recovery'
import type { Annotation } from './transaction-history'
import { seoulDay, type IncomeRecord, type RecurringIncome } from './income'
import { installmentShare } from './card-installments'

export type AccountKind = 'asset' | 'credit'
export type Account = { id: string; name: string; kind: AccountKind; opening: number; openedOn?: string }
/** A minor category; budgets are set on its group. */
export type Category = { id: string; name: string; groupId: string }
export type CategoryGroup = { id: string; name: string; budget: number | null }
export type SpendingTarget = { id: string; name: string; isDefault?: boolean }
type RecurringPayment = { id: string; name: string; due: string; amount: number; purchaseId?: string }
export type Purchase = {
  id: string
  merchant: string
  date: string
  amount: number
  accountId: string
  categoryId: string
  status: 'pending' | 'approved'
  /** Who the money was for; empty means the default target. */
  targetId?: string
}
/** A sample own transfer between two asset accounts (posted by a goal contribution). */
export type Transfer = { id: string; from: string; to: string; amount: string; date: string; label: string }
export type Finance = {
  statements?: import('./card-statements').Statement[]
  cardPayments?: import('./card-statements').Payment[]
  statementRevisions?: import('./card-statements').Statement[]
  accounts: Account[]
  groups: CategoryGroup[]
  categories: Category[]
  targets?: SpendingTarget[]
  /** Merchant names the user corrected, by purchase id; the purchase keeps the name it was entered with. */
  displayNames?: Record<string, string>
  /** The month's total budget; empty means it is the sum of the group budgets. */
  totalBudget?: number | null
  purchases: Purchase[]
  recoveryEvents?: RecoveryEvent[]
  recurring?: RecurringPayment[]
  ledgerStartsOn?: string
  annotations?: Record<string, Annotation>
  incomes?: IncomeRecord[]
  recurringIncomes?: RecurringIncome[]
  transfers?: Transfer[]
  installmentPlans?: import('./card-installments').InstallmentPlan[]
}

export const storageKey = 'asset-management:demo:v1'
const seoulDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
})
const sampleAccountIds = new Set(['bank', 'cash', 'card'])

export function today() {
  return seoulDate.format(new Date())
}

function atDate(date: string, monthsAgo: number, day: number) {
  const [year, month] = date.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1 - monthsAgo, day)).toISOString().slice(0, 10)
}

export function demoRecurringHref(month: string, id?: string) {
  const query = new URLSearchParams({ mode: 'demo', month })
  if (id) query.set('id', id)
  return '/recurring-payments?' + query
}

export function demoMonthlyPayments(data: Finance, month: string) {
  const approved = data.purchases.filter(p => p.status === 'approved')
  const approvedIds = new Set(approved.map(p => p.id))
  const payments = (data.recurring ?? [])
    .filter(item => item.due.startsWith(month))
    .sort((a, b) => a.due.localeCompare(b.due) || a.name.localeCompare(b.name, 'ko'))
    .map(item => ({ ...item, paid: !!item.purchaseId && approvedIds.has(item.purchaseId) }))
  const remaining = payments.filter(item => !item.paid)
  const scheduled = remaining.reduce((sum, item) => sum + BigInt(item.amount), 0n)
  const ledger = approved.filter(p => p.date.startsWith(month)).reduce((sum,p) => sum + BigInt(p.amount), 0n)
  const spent = [...installmentBudgetShift(data, month).values()].reduce((sum, v) => sum + v, ledger)
  const installment = installmentBudgetBills(data, month)
  const budget = demoTotalBudget(data)
  return { payments, remaining, scheduled, spent, installment, budget }
}

const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1

/** Budgets count a card installment by the month each bill was spent: the purchase month drops the planned principal
 * and each bill's principal and fee count the month before it is billed, never before the purchase month. */
function installmentMoves(data: Finance, month: string) {
  const approved = new Map(data.purchases.filter(p => p.status === 'approved').map(p => [p.id, p]))
  const target = monthIndex(month)
  return (data.installmentPlans ?? []).flatMap((plan) => {
    const purchase = approved.get(plan.purchase_id)
    if (!purchase) return []
    const bought = monthIndex(purchase.date)
    let bills = 0n
    for (let n = 1; n <= plan.payment_count; n++)
      if (Math.max(monthIndex(plan.first_month) + n - 2, bought) === target)
        bills += installmentShare(BigInt(plan.principal_minor), plan.payment_count, n)
          + installmentShare(BigInt(plan.fee_minor), plan.payment_count, n)
    return [{ categoryId: purchase.categoryId, drop: bought === target ? BigInt(plan.principal_minor) : 0n, bills }]
  })
}

/** The installment moves per category. The ledger keeps the whole purchase. */
export function installmentBudgetShift(data: Finance, month: string) {
  const shift = new Map<string, bigint>()
  for (const { categoryId, drop, bills } of installmentMoves(data, month))
    if (bills !== drop) shift.set(categoryId, (shift.get(categoryId) ?? 0n) + bills - drop)
  return shift
}

/** The installment bills counted this month (billed next month), already inside the budget's spending. */
export function installmentBudgetBills(data: Finance, month: string) {
  return installmentMoves(data, month).reduce((sum, move) => sum + move.bills, 0n)
}

/** Each group's budget and its spending this month, counting installment purchases by their monthly share. */
export function demoGroupBudgets(data: Finance, month: string) {
  const groupOf = new Map(data.categories.map((c) => [c.id, c.groupId]))
  const spent = new Map<string, bigint>()
  const add = (categoryId: string, amount: bigint) => {
    const group = groupOf.get(categoryId) ?? 'other'
    spent.set(group, (spent.get(group) ?? 0n) + amount)
  }
  for (const p of data.purchases) if (p.status === 'approved' && p.date.startsWith(month)) add(p.categoryId, BigInt(Math.round(p.amount)))
  for (const [categoryId, amount] of installmentBudgetShift(data, month)) add(categoryId, amount)
  return data.groups.map((g) => ({ ...g, spent: spent.get(g.id) ?? 0n }))
}

export function demoTotalBudget(data: Finance) {
  return data.totalBudget != null ? BigInt(data.totalBudget) : data.groups.reduce((sum, g) => sum + BigInt(g.budget ?? 0), 0n)
}

/** The spending catalog agreed on 2026-12-10: groups and their minor categories, with sample budgets on three groups. */
const demoCatalog: [string, string, number | null, string[]][] = [
  ['food', '식비', 350000, ['외식', '카페·간식', '배달', '술', '장보기']],
  ['housing', '고정비', null, ['월세·관리비', '공과금', '통신비', '구독', '보험료']],
  ['transport', '교통', 120000, ['대중교통', '택시', '자동차·주유', '주차', '공유 이동수단']],
  ['shopping', '쇼핑·꾸밈', null, ['의류', '잡화', '미용', '전자기기']],
  ['living', '생활', 250000, ['생필품', '주방·욕실', '가구·가전']],
  ['leisure', '여가', null, ['문화생활', '운동', '모임']],
  ['travel', '여행', null, ['숙박', '교통', '식비', '활동', '쇼핑']],
  ['education', '자기개발', null, ['자격증', '강의', '도서·학습']],
  ['health', '의료·건강', null, ['병원', '약국', '건강검진', '영양제·건강용품']],
  ['gifts', '선물·경조', null, ['선물', '경조사', '기념일', '가족 지원', '명절']],
  ['fees', '금융·세금', null, ['대출이자', '세금', '수수료']],
  ['other', '기타', null, ['미분류', '기타 지출']],
]
export const demoGroups = (): CategoryGroup[] => demoCatalog.map(([id, name, budget]) => ({ id, name, budget }))
export const demoCategories = (): Category[] => demoCatalog.flatMap(([groupId, , , names]) =>
  names.map((name, index) => ({ id: `${groupId}-${index + 1}`, name, groupId })))
export const demoTargets = (): SpendingTarget[] => [
  { id: 'me', name: '나', isDefault: true }, { id: 'partner', name: '연인' }, { id: 'family', name: '가족' },
  { id: 'friend', name: '친구' }, { id: 'coworker', name: '동료' }, { id: 'etc', name: '기타' },
]
/** Sample categories saved before the catalog had groups. */
const legacyCategoryIds: Record<string, string> = { food: 'food-1', transport: 'transport-1', life: 'living-1' }

export function demoRecurringPayments(date: string): RecurringPayment[] {
  const month = date.slice(0, 7)
  return [
    { id: 'demo-phone', name: '통신비', due: month + '-26', amount: 45000 },
    { id: 'demo-subscriptions', name: '정기 구독', due: month + '-27', amount: 32000 },
    { id: 'demo-utilities', name: '공과금', due: month + '-28', amount: 85000 },
    { id: 'demo-transport', name: '대중교통', due: date, amount: 2800, purchaseId: '3' },
  ]
}

// Sample salary lands on the living account; the pay day is never after today so this month's salary is already in.
export function demoIncomeSeed(date: string): Pick<Finance, 'incomes' | 'recurringIncomes'> {
  const month = date.slice(0, 7)
  const payDay = Math.min(Number(date.slice(8)), 10)
  const base = { memo: '', reversed: false, reversal_reason: null }
  return {
    recurringIncomes: [{ id: 'demo-salary', name: '월급', category_id: 'salary', account_id: 'bank', amount_minor: '3500000',
      day_of_month: payDay, starts_on: month + '-01', active: true, version: 1 }],
    incomes: [
      { ...base, id: 'demo-income-salary', category_id: 'salary', account_id: 'bank', amount_minor: '3500000', payer: '회사',
        received_at: atDate(date, 0, payDay) + 'T09:00:00+09:00', recurring_id: 'demo-salary', recurring_month: month },
      { ...base, id: 'demo-income-used', category_id: 'used', account_id: 'cash', amount_minor: '45000', payer: '중고 거래',
        received_at: atDate(date, 0, Math.min(Number(date.slice(8)), 2)) + 'T18:00:00+09:00', recurring_id: null, recurring_month: null },
    ],
  }
}

// Sample: the household goods bought on the card today are paid in three interest-free bills from next month.
export function demoInstallmentSeed(date: string, purchases: Purchase[]): Pick<Finance, 'installmentPlans'> {
  const purchase = purchases.find((p) => p.id === '7' && p.accountId === 'card' && p.status === 'approved')
  if (!purchase) return { installmentPlans: [] }
  return { installmentPlans: [{ purchase_id: purchase.id, first_month: atDate(purchase.date, -1, 1).slice(0, 7), payment_count: 3,
    principal_minor: String(purchase.amount), fee_minor: '0', version: 1 }] }
}

/** Received, not reversed sample incomes up to and including `until` (a Seoul day). */
export function postedIncomes(data: Finance, until = '9999-12-31') {
  return (data.incomes ?? []).filter((income) => !income.reversed && seoulDay(income.received_at) <= until)
}

export function demoFinance(): Finance {
  const date = today()
  const day = Number(date.slice(8))
  const purchases: Purchase[] = [
    { id: '1', merchant: '동네 마트', date: atDate(date, 0, Math.min(day, 5)), amount: 46500, accountId: 'bank', categoryId: 'living-1', status: 'approved' },
    { id: '2', merchant: '점심 식사', date: atDate(date, 0, Math.min(day, 9)), amount: 12800, accountId: 'card', categoryId: 'food-1', status: 'approved', targetId: 'coworker' },
    { id: '5', merchant: '월간 장보기', date: atDate(date, 0, Math.min(day, 14)), amount: 82900, accountId: 'bank', categoryId: 'food-5', status: 'approved', targetId: 'family' },
    { id: '6', merchant: '대중교통 정기권', date: atDate(date, 0, Math.min(day, 20)), amount: 68700, accountId: 'card', categoryId: 'transport-1', status: 'approved' },
    { id: '10', merchant: '영화관', date: atDate(date, 0, Math.min(day, 12)), amount: 28000, accountId: 'card', categoryId: 'leisure-1', status: 'approved', targetId: 'partner' },
    { id: '11', merchant: '꽃집', date: atDate(date, 0, Math.min(day, 12)), amount: 35000, accountId: 'card', categoryId: 'gifts-3', status: 'approved', targetId: 'partner' },
    { id: '7', merchant: '생활용품', date, amount: 163000, accountId: 'card', categoryId: 'living-1', status: 'approved' },
    { id: '8', merchant: '동네 식당', date, amount: 18000, accountId: 'card', categoryId: 'food-1', status: 'pending', targetId: 'friend' },
    { id: '9', merchant: '생활용품점', date, amount: 32000, accountId: 'card', categoryId: 'living-2', status: 'pending' },
    { id: '3', merchant: '대중교통', date, amount: 2800, accountId: 'card', categoryId: 'transport-1', status: 'pending' },
    { id: '4', merchant: '카페', date, amount: 5500, accountId: 'cash', categoryId: 'food-2', status: 'pending' },
  ]
  return {
    ...demoIncomeSeed(date),
    ...demoInstallmentSeed(date, purchases),
    recurring: demoRecurringPayments(date),
    ledgerStartsOn: date.slice(0, 7) + '-01',
    accounts: [
      { id: 'bank', name: '생활비 통장', kind: 'asset', opening: 2480000 },
      { id: 'cash', name: '현금', kind: 'asset', opening: 150000 },
      { id: 'card', name: '생활비 신용카드', kind: 'credit', opening: 125000 },
    ],
    groups: demoGroups(),
    categories: demoCategories(),
    targets: demoTargets(),
    purchases,
  }
}

export function demoRecoveryEvents(): RecoveryEvent[] {
  const date = today()
  return [
    { event_id: 'demo-notice-1', device_event_id: 'demo-notice-1', source_package: 'com.example.card',
      received_at: date + 'T14:20:00+09:00', status: 'parse_failed', error_code: 'missing_fields' },
    { event_id: 'demo-notice-2', device_event_id: 'demo-notice-2', source_package: 'com.example.bank',
      received_at: date + 'T09:35:00+09:00', status: 'parse_failed', error_code: 'unrecognized_format' },
  ]
}

export function readDemoFinance(storage: Pick<Storage, 'getItem'>): Finance {
  const saved = storage.getItem(storageKey)
  if (!saved) return demoFinance()
  const date = today()
  const { openingHistory, ...original } = JSON.parse(saved) as Finance & { openingHistory?: { date: string }[] }
  const lastLegacyMonth = openingHistory?.at(-1)?.date
  const defaultPayments = demoRecurringPayments(date)
  const recurring = original.recurring?.filter((item) => item.due.startsWith(date.slice(0, 7)))
  // Samples saved before the catalog had groups move to the catalog; their budgets are set again on groups.
  const regrouped = original.groups ? {} : {
    groups: demoGroups(), categories: demoCategories(),
    purchases: (original.purchases ?? []).map((p) => ({ ...p, categoryId: legacyCategoryIds[p.categoryId] ?? 'other-1' })),
  }
  return {
    ...(original.incomes ? {} : demoIncomeSeed(date)),
    ...(original.installmentPlans ? {} : demoInstallmentSeed(date, original.purchases ?? [])),
    ...original,
    ...regrouped,
    targets: original.targets ?? demoTargets(),
    accounts: original.accounts.map((account) => account.openedOn || sampleAccountIds.has(account.id)
      ? account : { ...account, openedOn: date }),
    ledgerStartsOn: original.ledgerStartsOn ?? (lastLegacyMonth ? atDate(lastLegacyMonth, -1, 1) : date.slice(0, 7) + '-01'),
    recurring: recurring && (recurring.length > 0 || original.recurring?.length === 0) ? recurring.map((item) => ({
      ...item, name: item.name ?? defaultPayments.find((entry) => entry.id === item.id)?.name ?? '정기 결제',
    })) : defaultPayments,
  }
}

/** Sample transfers on or before `until` (a Seoul day). */
export function postedTransfers(data: Finance, until = '9999-12-31') {
  return (data.transfers ?? []).filter((transfer) => transfer.date <= until)
}

export function accountBalance(account: Account, approved: Purchase[], payments: NonNullable<Finance['cardPayments']> = [], incomes: IncomeRecord[] = [], transfers: Transfer[] = []) {
  const purchases = approved
    .filter((purchase) => purchase.accountId === account.id)
    .reduce((total, purchase) => total + purchase.amount, 0)
  const paid = payments.filter(p=>p.bank===account.id || p.card_id===account.id).reduce((v,p)=>v+Number(p.amount),0)
  const received = incomes.filter((income) => !income.reversed && income.account_id === account.id).reduce((v, income) => v + Number(income.amount_minor), 0)
  const moved = transfers.reduce((v, t) => v + (t.to === account.id ? Number(t.amount) : 0) - (t.from === account.id ? Number(t.amount) : 0), 0)
  return account.opening + (account.kind === 'credit' ? purchases : -purchases) - paid + received + moved
}

export function amount(value: FormDataEntryValue | null, minimum = 0) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed >= minimum && parsed <= 100_000_000_000 ? parsed : null
}
