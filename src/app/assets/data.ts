import { accountBalance, postedIncomes, readDemoFinance, storageKey, today as seoulToday, type Finance } from '@/lib/local-finance'
import { expectedIncome, type IncomeRecord, type RecurringIncome } from '@/lib/income'
import { addMonths, schedule, seoulDay, type BalanceRow, type FlowItem, type Loan, type LoanInput, type LoanPayment } from '@/lib/assets'
import { holdings, replay, scale } from '@/lib/investment-book'
import { readBook } from '../investments/portfolio-data'

export type AssetData = {
  accounts: BalanceRow[]
  loans: Loan[]
  payments: LoanPayment[]
  categories: { id: string; name: string }[]
  repayAccounts: { id: string; name: string }[]
  closings: { month: string; net_minor: string | null }[]
  investments: bigint | null
  investmentNote: string
}
type AssetDemo = Finance & { loans?: Loan[]; loanPayments?: LoanPayment[] }

const errors: Record<string, string> = {
  UNAUTHORIZED: '연결된 사용자 세션이 필요합니다.',
  SUPABASE_NOT_CONFIGURED: 'Supabase 연결이 설정되지 않았습니다.',
  LOAN_REQUEST_CONFLICT: '같은 요청이 다른 내용으로 저장됐습니다. 화면을 새로고침하세요.',
  LOAN_NAME_TAKEN: '같은 이름의 대출이 이미 있습니다.',
  LOAN_NOT_FOUND: '대출을 찾을 수 없습니다.',
  REPAYMENT_ACCOUNT_INVALID: '상환 계좌는 사용 중인 원화 예금 계좌여야 합니다.',
  INTEREST_CATEGORY_INVALID: '이자 카테고리를 다시 선택하세요.',
  LOAN_PRINCIPAL_EXCEEDS_BALANCE: '상환 원금이 남은 원금보다 큽니다.',
  LOAN_PAYMENT_BEFORE_BALANCE: '상환일은 남은 원금 기준일 이후여야 합니다.',
  INVALID_INPUT: '입력값을 확인하세요.',
}
async function api(query: string, body?: unknown) {
  const res = await fetch('/api/assets' + query,
    body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' })
  const value = await res.json()
  if (!res.ok) throw Error(errors[value.error] || '자산·부채 요청을 처리하지 못했습니다. ' + value.error)
  return value
}

/** Investment value in won from the shared investment book; null when any holding lacks a quote. */
async function investmentValue(demo: boolean): Promise<[bigint | null, string]> {
  try {
    const book = await readBook(demo)
    const ledger = replay(book)
    const rows = holdings([...ledger.stocks, ...ledger.cash], book.quotes)
    if (rows.some((row) => row.value === null)) return [null, '시세나 환율이 없는 종목이 있어 투자 평가액을 합산하지 않았습니다.']
    const total = rows.reduce((sum, row) => sum + row.value!, 0n) + ledger.wonCash
    return [(total + scale / 2n) / scale, '최근 시세·환율 기준 평가액']
  } catch {
    return [null, '투자 데이터를 불러오지 못했습니다.']
  }
}

// Sample: one personal loan started eight months before the sample ledger, repaid from the living account.
function demoLoan(f: Finance): Loan {
  const startMonth = addMonths((f.ledgerStartsOn ?? '2026-01-01').slice(0, 7), -8)
  const base: Loan = {
    id: 'demo-loan', account_id: 'demo-loan', name: '신용대출', lender: '샘플 은행', original_principal_minor: '10000000',
    annual_rate: '5.1', method: 'equal_payment', start_date: startMonth + '-10', term_months: 36, payment_day: 25,
    repayment_account_id: 'bank', interest_category_id: 'life', opening_minor: '10000000',
    opening_at: startMonth + '-10T00:00:00+09:00', balance_minor: '10000000',
  }
  const start = f.ledgerStartsOn ?? startMonth + '-10'
  const due = schedule(base, [], start).filter((row) => row.due < start)
  const opening = due.at(-1)?.balance ?? 10000000n
  return { ...base, opening_minor: opening.toString(), opening_at: start + 'T00:00:00+09:00', balance_minor: opening.toString() }
}
function demoState(f: AssetDemo) {
  const loans = f.loans ?? [demoLoan(f)]
  const payments = f.loanPayments ?? []
  return {
    loans: loans.map((loan) => ({
      ...loan,
      balance_minor: (BigInt(loan.opening_minor) - payments.filter((p) => p.loan_id === loan.id)
        .reduce((sum, p) => sum + BigInt(p.principal_minor), 0n)).toString(),
    })),
    payments,
  }
}
export function demoData(f: AssetDemo): Omit<AssetData, 'investments' | 'investmentNote'> {
  const { loans, payments } = demoState(f)
  const approved = f.purchases.filter((p) => p.status === 'approved')
  return {
    accounts: [
      ...f.accounts.map((account) => {
        const paid = payments.filter((p) => p.from_account_id === account.id)
          .reduce((sum, p) => sum + BigInt(p.principal_minor) + BigInt(p.interest_minor), 0n)
        return {
          id: account.id, name: account.name, kind: account.kind === 'credit' ? 'liability' as const : 'asset' as const,
          balance_minor: (BigInt(Math.round(accountBalance(account, approved, f.cardPayments, postedIncomes(f)))) - paid).toString(),
        }
      }),
      ...loans.map((loan) => ({ id: loan.account_id, name: loan.name, kind: 'liability' as const, balance_minor: loan.balance_minor, loan: true })),
    ],
    loans,
    payments,
    categories: f.categories.map(({ id, name }) => ({ id, name })),
    repayAccounts: f.accounts.filter((a) => a.kind === 'asset').map(({ id, name }) => ({ id, name })),
    closings: [],
  }
}

export async function load(demo: boolean): Promise<AssetData> {
  const [value, note] = await investmentValue(demo)
  if (demo) return { ...demoData(readDemoFinance(localStorage) as AssetDemo), investments: value, investmentNote: note }
  const ws = await api('?view=workspace')
  return {
    accounts: ws.accounts.map((a: BalanceRow & { loan: boolean }) => ({ id: a.id, name: a.name, kind: a.kind, balance_minor: a.balance_minor, loan: a.loan })),
    loans: ws.loans, payments: ws.payments, categories: ws.categories, closings: ws.closings,
    repayAccounts: ws.accounts.filter((a: BalanceRow & { loan: boolean }) => a.kind === 'asset').map((a: BalanceRow) => ({ id: a.id, name: a.name })),
    investments: value, investmentNote: note,
  }
}

/** Committed outflows other than loans: card installments and unpaid recurring payments (KRW only). */
export async function forecast(demo: boolean, from: string): Promise<{ items: FlowItem[]; foreign: number }> {
  const today = seoulToday()
  const incomeItems = (plans: RecurringIncome[], records: IncomeRecord[]) =>
    expectedIncome(plans, records, from, 12, today).map((item) => ({ ...item, source: 'income' as const }))
  if (demo) {
    const f = readDemoFinance(localStorage)
    // Sample recurring payments repeat monthly on the same day; this month's paid ones are already in the ledger.
    const items = Array.from({ length: 12 }, (_, i) => addMonths(from, i)).flatMap((month, i) =>
      (f.recurring ?? []).filter((item) => i > 0 || !item.purchaseId).map((item) => ({
        month, source: 'recurring' as const, label: item.name, amount: BigInt(Math.round(item.amount)),
        detail: Number(item.due.slice(8)) + '일 결제 예정',
      })))
    return { items: [...incomeItems(f.recurringIncomes ?? [], f.incomes ?? []), ...items], foreign: 0 }
  }
  const [{ months }, income] = await Promise.all([
    api('?' + new URLSearchParams({ view: 'forecast', from })),
    // Without the income tables the forecast still shows outflows.
    fetch('/api/income?month=' + today.slice(0, 7), { cache: 'no-store' }).then((res) => res.ok ? res.json() : null).catch(() => null),
  ])
  let foreign = 0
  const items: FlowItem[] = income ? incomeItems(income.recurring, income.records) : []
  for (const m of months as { month: string; installments: { label: string; detail: string; amount_minor: string | null }[]; recurring: { label: string; due_on: string; currency: string; amount_minor: string }[] }[]) {
    for (const item of m.installments) if (item.amount_minor !== null) items.push({ month: m.month, source: 'installment', label: item.label, detail: item.detail, amount: BigInt(item.amount_minor) })
    for (const item of m.recurring) {
      if (item.currency !== 'KRW') { foreign++; continue }
      items.push({ month: m.month, source: 'recurring', label: item.label, detail: Number(item.due_on.slice(8)) + '일 결제 예정', amount: BigInt(item.amount_minor) })
    }
  }
  return { items, foreign }
}

const seoulTime = (date: string) => date + 'T12:00:00+09:00'

export async function registerLoan(demo: boolean, input: LoanInput, request: string) {
  const body = { ...input, name: input.name.trim(), lender: input.lender.trim(), term_months: Number(input.term_months),
    payment_day: Number(input.payment_day), balance_at: seoulTime(input.balance_at), request_id: request }
  if (!demo) return api('', { action: 'loan', loan: body })
  await navigator.locks.request(storageKey, async () => {
    const f = readDemoFinance(localStorage) as AssetDemo
    const { loans, payments } = demoState(f)
    if (loans.some((loan) => loan.name.toLowerCase() === body.name.toLowerCase())) throw Error(errors.LOAN_NAME_TAKEN)
    const id = 'loan-' + request
    loans.push({ ...body, id, account_id: id, original_principal_minor: input.original_principal_minor, opening_minor: input.balance_minor,
      opening_at: body.balance_at, balance_minor: input.balance_minor })
    localStorage.setItem(storageKey, JSON.stringify({ ...f, loans, loanPayments: payments }))
  })
}

export type PaymentInput = { loan_id: string; paid_on: string; installment: number | null; from_account_id: string; principal_minor: string; interest_minor: string }
export async function recordPayment(demo: boolean, input: PaymentInput, request: string) {
  const body = { loan_id: input.loan_id, paid_at: seoulTime(input.paid_on), installment: input.installment, from_account_id: input.from_account_id,
    principal_minor: input.principal_minor, interest_minor: input.interest_minor, request_id: request }
  if (!demo) return api('', { action: 'payment', payment: body })
  await navigator.locks.request(storageKey, async () => {
    const f = readDemoFinance(localStorage) as AssetDemo
    const { loans, payments } = demoState(f)
    const loan = loans.find((item) => item.id === input.loan_id)
    if (!loan) throw Error(errors.LOAN_NOT_FOUND)
    if (payments.some((p) => p.id === request)) return
    if (BigInt(input.principal_minor) > BigInt(loan.balance_minor!)) throw Error(errors.LOAN_PRINCIPAL_EXCEEDS_BALANCE)
    if (input.paid_on <= seoulDay(loan.opening_at)) throw Error(errors.LOAN_PAYMENT_BEFORE_BALANCE)
    payments.push({ id: request, ...body, paid_at: body.paid_at })
    localStorage.setItem(storageKey, JSON.stringify({ ...f, loans, loanPayments: payments }))
  })
}
