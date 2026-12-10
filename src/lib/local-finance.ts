import type { RecoveryEvent } from './notification-recovery'
import type { Annotation } from './transaction-history'
import { seoulDay, type IncomeRecord, type RecurringIncome } from './income'
import { installmentShare } from './card-installments'

export type AccountKind = 'asset' | 'credit'
export type Account = { id: string; name: string; kind: AccountKind; opening: number; openedOn?: string }
export type Category = { id: string; name: string; budget: number }
type RecurringPayment = { id: string; name: string; due: string; amount: number; purchaseId?: string }
export type Purchase = {
  id: string
  merchant: string
  date: string
  amount: number
  accountId: string
  categoryId: string
  status: 'pending' | 'approved'
}
/** A sample own transfer between two asset accounts (posted by a goal contribution). */
export type Transfer = { id: string; from: string; to: string; amount: string; date: string; label: string }
export type Finance = {
  statements?: import('./card-statements').Statement[]
  cardPayments?: import('./card-statements').Payment[]
  statementRevisions?: import('./card-statements').Statement[]
  accounts: Account[]
  categories: Category[]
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
  const budget = data.categories.reduce((sum,c) => sum + BigInt(c.budget), 0n)
  return { payments, remaining, scheduled, spent, budget }
}

const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1

/** Budgets count a card installment by the month each bill was spent, per category: the purchase month drops the
 * planned principal and each bill's principal and fee count the month before it is billed, never before the purchase
 * month. The ledger keeps the whole purchase. */
export function installmentBudgetShift(data: Finance, month: string) {
  const shift = new Map<string, bigint>()
  const approved = new Map(data.purchases.filter(p => p.status === 'approved').map(p => [p.id, p]))
  const target = monthIndex(month)
  for (const plan of data.installmentPlans ?? []) {
    const purchase = approved.get(plan.purchase_id)
    if (!purchase) continue
    const bought = monthIndex(purchase.date)
    let amount = bought === target ? -BigInt(plan.principal_minor) : 0n
    for (let n = 1; n <= plan.payment_count; n++)
      if (Math.max(monthIndex(plan.first_month) + n - 2, bought) === target)
        amount += installmentShare(BigInt(plan.principal_minor), plan.payment_count, n)
          + installmentShare(BigInt(plan.fee_minor), plan.payment_count, n)
    if (amount) shift.set(purchase.categoryId, (shift.get(purchase.categoryId) ?? 0n) + amount)
  }
  return shift
}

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
    { id: '1', merchant: '동네 마트', date: atDate(date, 0, Math.min(day, 5)), amount: 46500, accountId: 'bank', categoryId: 'life', status: 'approved' },
    { id: '2', merchant: '점심 식사', date: atDate(date, 0, Math.min(day, 9)), amount: 12800, accountId: 'card', categoryId: 'food', status: 'approved' },
    { id: '5', merchant: '월간 장보기', date: atDate(date, 0, Math.min(day, 14)), amount: 82900, accountId: 'bank', categoryId: 'food', status: 'approved' },
    { id: '6', merchant: '대중교통 정기권', date: atDate(date, 0, Math.min(day, 20)), amount: 68700, accountId: 'card', categoryId: 'transport', status: 'approved' },
    { id: '7', merchant: '생활용품', date, amount: 163000, accountId: 'card', categoryId: 'life', status: 'approved' },
    { id: '8', merchant: '동네 식당', date, amount: 18000, accountId: 'card', categoryId: 'food', status: 'pending' },
    { id: '9', merchant: '생활용품점', date, amount: 32000, accountId: 'card', categoryId: 'life', status: 'pending' },
    { id: '3', merchant: '대중교통', date, amount: 2800, accountId: 'card', categoryId: 'transport', status: 'pending' },
    { id: '4', merchant: '카페', date, amount: 5500, accountId: 'cash', categoryId: 'food', status: 'pending' },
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
    categories: [
      { id: 'food', name: '식비', budget: 350000 },
      { id: 'transport', name: '교통', budget: 120000 },
      { id: 'life', name: '생활', budget: 250000 },
    ],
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
  return {
    ...(original.incomes ? {} : demoIncomeSeed(date)),
    ...(original.installmentPlans ? {} : demoInstallmentSeed(date, original.purchases ?? [])),
    ...original,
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
