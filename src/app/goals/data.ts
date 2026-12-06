import { readDemoFinance, storageKey, today as seoulToday, type Finance } from '@/lib/local-finance'
import { lastDay, schedule, seoulDay, type Loan, type LoanPayment } from '@/lib/assets'
import { addMonths, type Contribution, type Goal, type GoalInput, type GoalStatus, type SavingsAccount, type SpendingMonth } from '@/lib/goals'
import type { IncomeRecord } from '@/lib/income'
import { demoData } from '../assets/data'

export type GoalData = {
  goals: Goal[]
  contributions: Contribution[]
  accounts: SavingsAccount[]
  settings: { income: bigint | null; version: number }
  spending: SpendingMonth[]
  loanPrincipal: bigint
  /** Ledger income receipts; once a month with receipts has finished, their average replaces the entered income. */
  incomes: IncomeRecord[]
}
type GoalDemo = Finance & {
  loans?: Loan[]; loanPayments?: LoanPayment[]
  goals?: Goal[]; goalContributions?: Contribution[]; savingsSettings?: { income: string | null; version: number }
}

const errors: Record<string, string> = {
  UNAUTHORIZED: '연결된 사용자 세션이 필요합니다.',
  SUPABASE_NOT_CONFIGURED: 'Supabase 연결이 설정되지 않았습니다.',
  GOAL_REQUEST_CONFLICT: '같은 요청이 다른 내용으로 저장됐습니다. 화면을 새로고침하세요.',
  GOAL_NAME_TAKEN: '같은 이름의 목표가 이미 있습니다.',
  GOAL_VERSION_CONFLICT: '다른 화면에서 목표가 바뀌었습니다. 새로고침 후 다시 저장하세요.',
  SETTINGS_VERSION_CONFLICT: '다른 화면에서 저축 계획이 바뀌었습니다. 새로고침 후 다시 저장하세요.',
  GOAL_NOT_FOUND: '목표를 찾을 수 없습니다.',
  GOAL_ACCOUNT_INVALID: '저축 계좌는 사용 중인 원화 예금 계좌여야 합니다.',
  GOAL_NOT_ACTIVE: '진행 중인 목표에만 저축을 기록할 수 있습니다.',
  GOAL_WITHDRAWAL_EXCEEDS_SAVED: '꺼내는 금액이 모은 금액보다 큽니다.',
  GOAL_TRANSFER_ACCOUNT_INVALID: '이체 계좌는 목표 계좌가 아닌 사용 중인 원화 예금 계좌여야 합니다.',
  CONFIRMED_LEDGER_IMMUTABLE: '결산을 저장한 달에는 이체를 기록할 수 없습니다. 날짜를 확인하세요.',
  INVALID_INPUT: '입력값을 확인하세요.',
}
async function api(path: string, body?: unknown) {
  const res = await fetch(path,
    body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' })
  const value = await res.json()
  if (!res.ok) throw Error(errors[value.error] || '목표·저축 요청을 처리하지 못했습니다. ' + value.error)
  return value
}

/** Principal due next month across loans: savings capacity must leave room for it (interest is already spending). */
function nextPrincipal(loans: Loan[], payments: LoanPayment[], today: string) {
  const next = addMonths(today.slice(0, 7), 1)
  return loans.flatMap((loan) => schedule(loan, payments, today)).filter((row) => row.due.startsWith(next))
    .reduce((sum, row) => sum + row.principal, 0n)
}

// Sample: an emergency fund and a dated trip goal, both earmarked from the living account.
function demoGoals(today: string): { goals: Goal[]; contributions: Contribution[] } {
  const month = today.slice(0, 7)
  const created = addMonths(month, -3) + '-01'
  const goals: Goal[] = [
    { id: 'demo-emergency', name: '비상금', target_minor: '3000000', target_date: null, account_id: 'bank', status: 'active', version: 1, created_on: created, saved_minor: '0' },
    { id: 'demo-trip', name: '여름 여행', target_minor: '1500000', target_date: addMonths(month, 7) + '-' + lastDay(addMonths(month, 7)), account_id: 'bank', status: 'active', version: 1, created_on: created, saved_minor: '0' },
  ]
  const contributions: Contribution[] = [
    { id: 'demo-c1', goal_id: 'demo-emergency', amount_minor: '500000', contributed_on: created, note: '시작 금액' },
    ...[-2, -1, 0].flatMap((offset, i) => [
      { id: 'demo-e' + i, goal_id: 'demo-emergency', amount_minor: '200000', contributed_on: addMonths(month, offset) + '-01', note: '월 저축' },
      { id: 'demo-t' + i, goal_id: 'demo-trip', amount_minor: '150000', contributed_on: addMonths(month, offset) + '-01', note: '월 저축' },
    ]),
  ]
  return { goals, contributions }
}
function demoState(f: GoalDemo, today: string) {
  const seed = f.goals ? null : demoGoals(today)
  const goals = f.goals ?? seed!.goals
  const contributions = f.goalContributions ?? seed!.contributions
  return {
    goals: goals.map((g) => ({ ...g, saved_minor: contributions.filter((c) => c.goal_id === g.id).reduce((sum, c) => sum + BigInt(c.amount_minor), 0n).toString() })),
    contributions,
    settings: f.savingsSettings ?? { income: '3500000', version: 1 },
  }
}
function save(f: GoalDemo, patch: Partial<GoalDemo>) {
  localStorage.setItem(storageKey, JSON.stringify({ ...f, ...patch }))
}

export async function load(demo: boolean): Promise<GoalData> {
  const today = seoulToday()
  if (demo) {
    const f = readDemoFinance(localStorage) as GoalDemo
    const assets = demoData(f)
    const { goals, contributions, settings } = demoState(f, today)
    const months = Array.from({ length: 12 }, (_, i) => addMonths(today.slice(0, 7), i - 11))
    const spending = months.map((month) => ({
      month,
      amount_minor: (f.purchases.filter((p) => p.status === 'approved' && p.date.startsWith(month)).reduce((sum, p) => sum + BigInt(Math.round(p.amount)), 0n)
        + assets.payments.filter((p) => seoulDay(p.paid_at).startsWith(month)).reduce((sum, p) => sum + BigInt(p.interest_minor), 0n)).toString(),
    }))
    return {
      goals, contributions, spending,
      accounts: assets.accounts.filter((a) => a.kind === 'asset' && !a.loan).map(({ id, name, balance_minor }) => ({ id, name, balance_minor })),
      settings: { income: settings.income === null ? null : BigInt(settings.income), version: settings.version },
      loanPrincipal: nextPrincipal(assets.loans, assets.payments, today),
      incomes: f.incomes ?? [],
    }
  }
  const [ws, assets, income] = await Promise.all([
    api('/api/goals?month=' + today.slice(0, 7)),
    api('/api/assets?view=workspace').catch(() => ({ loans: [], payments: [] })),
    api('/api/income?month=' + today.slice(0, 7)).catch(() => ({ records: [] })),
  ])
  return {
    goals: ws.goals, contributions: ws.contributions, accounts: ws.accounts, spending: ws.spending,
    settings: { income: ws.settings?.monthly_income_minor == null ? null : BigInt(ws.settings.monthly_income_minor), version: ws.settings?.version ?? 0 },
    loanPrincipal: nextPrincipal(assets.loans, assets.payments, today),
    incomes: income.records,
  }
}

async function locked(work: (f: GoalDemo, state: ReturnType<typeof demoState>) => void) {
  await navigator.locks.request(storageKey, async () => {
    const f = readDemoFinance(localStorage) as GoalDemo
    work(f, demoState(f, seoulToday()))
  })
}
const strip = (goals: Goal[]) => goals.map((g) => ({ ...g, saved_minor: '0' }))

export async function createGoal(demo: boolean, input: GoalInput, request: string) {
  const body = { request_id: request, name: input.name.trim(), target_minor: input.target_minor, target_date: input.target_date || null,
    account_id: input.account_id, initial_minor: input.initial_minor && input.initial_minor !== '0' ? input.initial_minor : null }
  if (!demo) return api('/api/goals', { action: 'create', goal: body })
  await locked((f, { goals, contributions }) => {
    if (goals.some((g) => g.status !== 'closed' && g.name.toLowerCase() === body.name.toLowerCase())) throw Error(errors.GOAL_NAME_TAKEN)
    const id = 'goal-' + request
    const today = seoulToday()
    save(f, {
      goals: strip([...goals, { id, name: body.name, target_minor: body.target_minor, target_date: body.target_date, account_id: body.account_id,
        status: 'active', version: 1, created_on: today, saved_minor: '0' }]),
      goalContributions: body.initial_minor ? [...contributions, { id: 'init-' + request, goal_id: id, amount_minor: body.initial_minor, contributed_on: today, note: '시작 금액' }] : contributions,
    })
  })
}

export async function updateGoal(demo: boolean, goal: Goal, input: GoalInput, status: GoalStatus) {
  const body = { goal_id: goal.id, expected_version: String(goal.version), name: input.name.trim(), target_minor: input.target_minor,
    target_date: input.target_date || null, status }
  if (!demo) return api('/api/goals', { action: 'update', goal: body })
  await locked((f, { goals, contributions }) => {
    const current = goals.find((g) => g.id === goal.id)
    if (!current) throw Error(errors.GOAL_NOT_FOUND)
    if (current.version !== goal.version) throw Error(errors.GOAL_VERSION_CONFLICT)
    if (status !== 'closed' && goals.some((g) => g.id !== goal.id && g.status !== 'closed' && g.name.toLowerCase() === body.name.toLowerCase())) throw Error(errors.GOAL_NAME_TAKEN)
    save(f, { goals: strip(goals.map((g) => g.id === goal.id ? { ...g, name: body.name, target_minor: body.target_minor, target_date: body.target_date, status, version: g.version + 1 } : g)), goalContributions: contributions })
  })
}

/** `transfer_account_id` (or '') also posts an own transfer from it into the goal's account; when withdrawing, back to it. */
export type ContributionInput = { goal_id: string; amount_minor: string; contributed_on: string; note: string; transfer_account_id: string }
export async function recordContribution(demo: boolean, input: ContributionInput, request: string) {
  const body = { request_id: request, ...input, note: input.note.trim(), transfer_account_id: input.transfer_account_id || null }
  if (!demo) return api('/api/goals', { action: 'contribute', goal: body })
  await locked((f, { goals, contributions }) => {
    const goal = goals.find((g) => g.id === input.goal_id)
    if (!goal) throw Error(errors.GOAL_NOT_FOUND)
    if (contributions.some((c) => c.id === request)) return
    if (goal.status !== 'active') throw Error(errors.GOAL_NOT_ACTIVE)
    if (BigInt(goal.saved_minor) + BigInt(input.amount_minor) < 0n) throw Error(errors.GOAL_WITHDRAWAL_EXCEEDS_SAVED)
    const other = body.transfer_account_id
    if (other && (other === goal.account_id || !f.accounts.some((a) => a.id === other && a.kind === 'asset'))) throw Error(errors.GOAL_TRANSFER_ACCOUNT_INVALID)
    const saving = !input.amount_minor.startsWith('-')
    const transfer = other ? { id: 'transfer-' + request, from: saving ? other : goal.account_id, to: saving ? goal.account_id : other,
      amount: input.amount_minor.replace('-', ''), date: input.contributed_on, label: goal.name + (saving ? ' 저축' : ' 인출') } : null
    save(f, {
      goals: strip(goals),
      goalContributions: [...contributions, { id: request, goal_id: goal.id, amount_minor: input.amount_minor, contributed_on: input.contributed_on, note: body.note,
        transfer_id: transfer?.id ?? null, transfer_account_id: other }],
      ...(transfer ? { transfers: [...(f.transfers ?? []), transfer] } : {}),
    })
  })
}

export async function saveIncome(demo: boolean, income: string | null, version: number) {
  if (!demo) return api('/api/goals', { action: 'settings', monthly_income_minor: income, expected_version: version })
  await locked((f, { goals, contributions, settings }) => {
    if (settings.version !== version) throw Error(errors.SETTINGS_VERSION_CONFLICT)
    save(f, { goals: strip(goals), goalContributions: contributions, savingsSettings: { income, version: version + 1 } })
  })
}
