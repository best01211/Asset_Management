import { addMonths, cleanCards, type Card, type Snapshot, type Txn } from '@/lib/assistant'
import { rate, reasonText, recommend } from '@/lib/card-benefits'
import { goalProgress } from '@/lib/goals'
import { averageIncome, recurringStatus, seoulDay } from '@/lib/income'
import { demoMonthlyPayments, installmentBudgetShift, postedIncomes, readDemoFinance, today as seoulToday } from '@/lib/local-finance'
import type { BudgetWorkspaceData } from '@/lib/monthly-budget'
import type { HistoryData } from '@/lib/transaction-history'
import { demoData } from '../assets/data'
import { load as loadCards } from '../card-benefits/data'
import { load as loadGoals, type GoalData } from '../goals/data'
import { load as loadIncome, type IncomeData } from '../income/data'

// Builds the assistant's ledger snapshot in the browser from the same loaders the screens use,
// so sample mode and connected mode answer from exactly what the user sees.

export type Message = { id: string; role: 'user' | 'assistant'; content: string; cards: Card[] }

const optional = <T,>(work: Promise<T>) => work.catch(() => null)
const day = (at: string) => /^\d{4}-\d{2}-\d{2}$/.test(at) ? at : seoulDay(at)

function goalsOf(data: GoalData | null, today: string): Snapshot['goals'] {
  if (!data) return null
  return data.goals.map((goal) => {
    const p = goalProgress(goal, data.contributions, today)
    return { name: goal.name, target: p.target, saved: p.saved, percent: p.percent, required: p.required, targetDate: goal.target_date, state: p.state }
  })
}
function incomeOf(data: IncomeData | null, today: string): Snapshot['income'] {
  if (!data) return null
  const month = today.slice(0, 7), previous = addMonths(month, -1)
  const live = data.records.filter((r) => !r.reversed)
  const sum = (m: string) => live.filter((r) => seoulDay(r.received_at).startsWith(m)).reduce((s, r) => s + BigInt(r.amount_minor), 0n)
  return {
    received: sum(month), previous: sum(previous), average: averageIncome(data.records, today).average,
    recurring: recurringStatus(data.recurring.filter((p) => p.active), data.records, month, today)
      .map((row) => ({ name: row.plan.name, due: row.due, amount: BigInt(row.plan.amount_minor), received: row.state === 'received' })),
  }
}
function recommender(ws: Awaited<ReturnType<typeof loadCards>> | null, today: string): Snapshot['recommend'] {
  if (!ws || !ws.cards.length) return null
  return (category, amount, date) => recommend(ws, { category_id: category, amount, date }, today)
    .map((r) => ({ card: r.card.name, benefit: r.benefit, rate: rate(r.rate_bps), note: r.reason === 'eligible' ? r.rule : reasonText[r.reason] }))
}

async function demoSnapshot(today: string): Promise<Snapshot> {
  const f = readDemoFinance(localStorage)
  const credit = new Set(f.accounts.filter((a) => a.kind === 'credit').map((a) => a.id))
  const accountName = (id: string) => f.accounts.find((a) => a.id === id)?.name ?? null
  const categoryOf = (id: string) => f.categories.filter((c) => c.id === id).map(({ id, name }) => ({ id, name }))
  const [goals, income, cards] = await Promise.all([optional(loadGoals(true)), optional(loadIncome(true)), optional(loadCards(true, today.slice(0, 7), today))])
  const transactions: Txn[] = [
    ...f.purchases.filter((p) => p.status === 'approved').map((p): Txn => ({
      id: p.id, day: p.date, name: p.merchant, amount: BigInt(Math.round(p.amount)), kind: credit.has(p.accountId) ? 'purchase_credit' : 'purchase_cash',
      categories: categoryOf(p.categoryId), account: accountName(p.accountId), reversed: false,
    })),
    ...postedIncomes(f).map((r): Txn => ({
      id: r.id, day: seoulDay(r.received_at), name: r.payer || (income?.categories.find((c) => c.id === r.category_id)?.name ?? '수입'),
      amount: BigInt(r.amount_minor), kind: 'income', account: accountName(r.account_id), reversed: false,
      categories: (income?.categories ?? []).filter((c) => c.id === r.category_id).map(({ id, name }) => ({ id, name })),
    })),
    ...demoData(f).payments.filter((p) => BigInt(p.interest_minor) > 0n).map((p): Txn => ({
      id: p.id + '-interest', day: seoulDay(p.paid_at), name: '대출 이자', amount: BigInt(p.interest_minor), kind: 'loan_interest',
      categories: [], account: accountName(p.from_account_id), reversed: false,
    })),
  ]
  const month = today.slice(0, 7)
  const payments = demoMonthlyPayments(f, month)
  const shift = installmentBudgetShift(f, month)
  const spentBy = (id: string) => (shift.get(id) ?? 0n) + f.purchases.filter((p) => p.status === 'approved' && p.categoryId === id && p.date.startsWith(month))
    .reduce((s, p) => s + BigInt(Math.round(p.amount)), 0n)
  return {
    today, demo: true, transactions,
    categories: f.categories.map(({ id, name }) => ({ id, name })),
    budget: { month, total: payments.budget, spent: payments.spent, scheduled: payments.scheduled,
      categories: f.categories.map((c) => ({ id: c.id, name: c.name, budget: BigInt(c.budget), spent: spentBy(c.id) })) },
    income: incomeOf(income, today), goals: goalsOf(goals, today),
    cardCategories: cards?.categories ?? [], recommend: recommender(cards, today),
  }
}

async function json<T>(path: string): Promise<T> {
  const res = await fetch(path, { cache: 'no-store' })
  if (!res.ok) throw Error(String(res.status))
  return res.json()
}

async function connectedSnapshot(today: string): Promise<Snapshot> {
  const month = today.slice(0, 7)
  const range = { from: addMonths(month, -12) + '-01', to: today }
  const [history, budget, goals, income, cards] = await Promise.all([
    optional(json<HistoryData>('/api/transactions?' + new URLSearchParams(range))),
    optional(json<BudgetWorkspaceData>('/api/budgets?' + new URLSearchParams({ month }))),
    optional(loadGoals(false)), optional(loadIncome(false)), optional(loadCards(false, month, today)),
  ])
  const transactions = history ? history.rows.filter((row) => row.currency === 'KRW').map((row): Txn => ({
    id: row.id, day: day(row.date), name: row.name, amount: BigInt(row.amount), kind: row.kind,
    categories: row.categories, account: row.accounts[0]?.name ?? null, reversed: Boolean(row.reversed),
  })) : null
  const categories = budget?.categories.map((c) => ({ id: c.category_id, name: c.name }))
    ?? [...new Map((transactions ?? []).flatMap((t) => t.kind === 'income' ? [] : t.categories).map((c) => [c.id, c])).values()]
  return {
    today, demo: false, transactions, categories,
    budget: budget ? {
      month, total: budget.total?.amount_minor == null ? null : BigInt(budget.total.amount_minor), spent: BigInt(budget.spent_minor),
      scheduled: budget.scheduled.filter((s) => s.currency === 'KRW').reduce((sum, s) => sum + BigInt(s.remaining_minor), 0n),
      categories: budget.categories.map((c) => ({ id: c.category_id, name: c.name, budget: c.amount_minor == null ? null : BigInt(c.amount_minor), spent: BigInt(c.spent_minor) })),
    } : null,
    income: incomeOf(income, today), goals: goalsOf(goals, today),
    cardCategories: cards?.categories ?? [], recommend: recommender(cards, today),
  }
}

// Reused for a minute so a follow-up question does not reload a year of ledger rows.
let cached: { key: string; at: number; snapshot: Promise<Snapshot> } | null = null
export function loadSnapshot(demo: boolean, fresh = false): Promise<Snapshot> {
  const today = seoulToday()
  const key = (demo ? 'demo:' : 'connected:') + today
  if (!fresh && cached && cached.key === key && Date.now() - cached.at < 60000) return cached.snapshot
  const snapshot = demo ? demoSnapshot(today) : connectedSnapshot(today)
  cached = { key, at: Date.now(), snapshot }
  snapshot.catch(() => { if (cached?.snapshot === snapshot) cached = null })
  return snapshot
}

// Conversation storage: the server keeps a signed-in user's conversation; sample mode keeps it in this browser.
const demoKey = 'asset-management:assistant:v1'
export function readDemoMessages(): Message[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(demoKey) ?? '[]')
    if (!Array.isArray(value)) return []
    return value.flatMap((m) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string' && typeof m.id === 'string'
      ? [{ id: m.id, role: m.role, content: m.content, cards: cleanCards(m.cards) ?? [] }] : [])
  } catch { return [] }
}
export function writeDemoMessages(messages: Message[]) {
  localStorage.setItem(demoKey, JSON.stringify(messages.slice(-40)))
}

export type ServerState = { messages: Message[]; askedToday: number; limit: number; configured: boolean }
export class AssistantError extends Error { constructor(public code: string, message: string) { super(message) } }

export const errorText: Record<string, string> = {
  UNAUTHORIZED: '내 데이터로 물어보려면 로그인한 사용자 세션이 필요합니다.',
  SUPABASE_NOT_CONFIGURED: 'Supabase 연결이 설정되지 않았습니다.',
  ASSISTANT_NOT_CONFIGURED: 'AI 비서가 아직 설정되지 않았습니다. 서버 환경 변수 OPENAI_API_KEY를 확인하세요.',
  ASSISTANT_DEMO_DISABLED: '샘플 모드에서는 AI 비서를 쓸 수 없도록 설정되어 있습니다.',
  ASSISTANT_DAILY_LIMIT: '오늘 질문 횟수를 모두 썼습니다. 내일 다시 물어봐 주세요.',
  ASSISTANT_UPSTREAM_FAILED: 'AI 응답을 받지 못했습니다. 잠시 후 다시 시도하세요.',
  ASSISTANT_REQUEST_DONE: '이미 저장된 질문입니다. 화면을 새로고침하세요.',
  INVALID_INPUT: '질문을 보낼 수 없습니다. 500자 이내로 다시 입력하세요.',
}

export async function readServerState(): Promise<ServerState> {
  const res = await fetch('/api/assistant', { cache: 'no-store' })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new AssistantError(body.error ?? 'FAILED', errorText[body.error] ?? '대화 기록을 불러오지 못했습니다.')
  return {
    messages: (body.messages as { id: string; role: 'user' | 'assistant'; content: string; cards: unknown }[])
      .map((m) => ({ id: m.id, role: m.role, content: m.content, cards: cleanCards(m.cards) ?? [] })),
    askedToday: body.asked_today, limit: body.limit, configured: body.configured,
  }
}

export async function post(body: Record<string, unknown>) {
  const res = await fetch('/api/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const value = await res.json().catch(() => ({}))
  if (!res.ok) throw new AssistantError(value.error ?? 'FAILED', errorText[value.error] ?? '요청을 처리하지 못했습니다.')
  return value
}
