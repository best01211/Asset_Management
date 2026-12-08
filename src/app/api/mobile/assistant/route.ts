import type { NextRequest } from 'next/server'
import { financeJson, requireFinanceUser } from '@/lib/finance-api'
import { addMonths, parseArguments, runTool, systemPrompt, type Card, type Snapshot, type Txn } from '@/lib/assistant'
import { assistantConfigured, chatRound, maxRounds, UpstreamError, type ChatMessage } from '@/lib/assistant-gpt'
import { rate, reasonText, recommend, type BenefitWorkspace } from '@/lib/card-benefits'
import { goalProgress, type Contribution, type Goal } from '@/lib/goals'
import { averageIncome, recurringStatus, seoulDay, type IncomeRecord, type RecurringIncome } from '@/lib/income'
import { today } from '@/lib/local-finance'
import type { BudgetWorkspaceData } from '@/lib/monthly-budget'
import { isUuid } from '@/lib/supabase/pending-expenses'
import { loadHistory } from '@/lib/supabase/transaction-history'

// The Android AI 금융 비서. The web assistant runs its tools in the browser; the app cannot run that code,
// so this route builds the same ledger snapshot on the server, runs the tool rounds itself and saves the turn.
type SupabaseClient = NonNullable<Awaited<ReturnType<typeof requireFinanceUser>>['supabase']>
type Workspace = { messages: { id: string; role: 'user' | 'assistant'; content: string; cards: Card[] | null; request_id: string; created_at: string }[]; asked_today: number }

const dailyLimit = () => Math.max(1, Number(process.env.ASSISTANT_DAILY_LIMIT) || 30)
const day = (at: string) => /^\d{4}-\d{2}-\d{2}$/.test(at) ? at : seoulDay(at)

async function snapshot(supabase: SupabaseClient, userId: string, date: string): Promise<Snapshot> {
  const month = date.slice(0, 7)
  const [history, budget, goals, income, cards] = await Promise.all([
    loadHistory(supabase, userId, addMonths(month, -12) + '-01', date).catch(() => null),
    supabase.rpc('read_budget_workspace', { p_month: month + '-01' }),
    supabase.rpc('goals_workspace', { p_month: month + '-01' }),
    supabase.rpc('income_workspace', { p_month: month + '-01' }),
    supabase.rpc('card_benefit_workspace', { p_month: month + '-01' }),
  ])
  const transactions = history ? history.rows.filter((row) => row.currency === 'KRW').map((row): Txn => ({
    id: row.id, day: day(row.date), name: row.name, amount: BigInt(row.amount), kind: row.kind,
    categories: row.categories, account: row.accounts[0]?.name ?? null, reversed: Boolean(row.reversed),
  })) : null
  const b = budget.error ? null : budget.data as BudgetWorkspaceData
  const g = goals.error ? null : goals.data as { goals: Goal[]; contributions: Contribution[] }
  const i = income.error ? null : income.data as { records: IncomeRecord[]; recurring: RecurringIncome[] }
  const c = cards.error ? null : cards.data as BenefitWorkspace
  const live = i?.records.filter((r) => !r.reversed) ?? []
  const received = (m: string) => live.filter((r) => seoulDay(r.received_at).startsWith(m)).reduce((s, r) => s + BigInt(r.amount_minor), 0n)
  return {
    today: date, demo: false, transactions,
    categories: b?.categories.map((x) => ({ id: x.category_id, name: x.name }))
      ?? [...new Map((transactions ?? []).flatMap((t) => t.kind === 'income' ? [] : t.categories).map((x) => [x.id, x])).values()],
    budget: b ? {
      month, total: b.total?.amount_minor == null ? null : BigInt(b.total.amount_minor), spent: BigInt(b.spent_minor),
      scheduled: b.scheduled.filter((s) => s.currency === 'KRW').reduce((sum, s) => sum + BigInt(s.remaining_minor), 0n),
      categories: b.categories.map((x) => ({ id: x.category_id, name: x.name, budget: x.amount_minor == null ? null : BigInt(x.amount_minor), spent: BigInt(x.spent_minor) })),
    } : null,
    income: i ? {
      received: received(month), previous: received(addMonths(month, -1)), average: averageIncome(i.records, date).average,
      recurring: recurringStatus(i.recurring.filter((p) => p.active), i.records, month, date)
        .map((row) => ({ name: row.plan.name, due: row.due, amount: BigInt(row.plan.amount_minor), received: row.state === 'received' })),
    } : null,
    goals: g ? g.goals.map((goal) => {
      const p = goalProgress(goal, g.contributions, date)
      return { name: goal.name, target: p.target, saved: p.saved, percent: p.percent, required: p.required, targetDate: goal.target_date, state: p.state }
    }) : null,
    cardCategories: c?.categories ?? [],
    recommend: c && c.cards.length ? (category, amount, on) => recommend(c, { category_id: category, amount, date: on }, date)
      .map((r) => ({ card: r.card.name, benefit: r.benefit, rate: rate(r.rate_bps), note: r.reason === 'eligible' ? r.rule : reasonText[r.reason] })) : null,
  }
}

export async function GET() {
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  const { data, error } = await supabase.rpc('assistant_workspace')
  if (error || !data) return financeJson({ error: 'ASSISTANT_WORKSPACE_FAILED' }, 500)
  const ws = data as Workspace
  return financeJson({
    messages: ws.messages.map((m) => ({ id: m.id, role: m.role, content: m.content, cards: m.cards ?? [] })),
    asked_today: ws.asked_today, limit: dailyLimit(), configured: assistantConfigured(),
  })
}

export async function POST(request: NextRequest) {
  let input: Record<string, unknown> | null
  try { input = await request.json() } catch { return financeJson({ error: 'INVALID_INPUT' }, 400) }
  const question = typeof input?.question === 'string' ? input.question.trim() : ''
  if (!input || !isUuid(input.request_id) || !question || question.length > 500) return financeJson({ error: 'INVALID_INPUT' }, 400)
  if (!assistantConfigured()) return financeJson({ error: 'ASSISTANT_NOT_CONFIGURED' }, 503)
  const { supabase, user, response } = await requireFinanceUser()
  if (!supabase) return response
  const { data, error } = await supabase.rpc('assistant_workspace')
  if (error || !data) return financeJson({ error: 'ASSISTANT_WORKSPACE_FAILED' }, 500)
  const ws = data as Workspace
  if (ws.messages.some((m) => m.request_id === input.request_id)) return financeJson({ error: 'ASSISTANT_REQUEST_DONE' }, 409)
  if (ws.asked_today >= dailyLimit()) return financeJson({ error: 'ASSISTANT_DAILY_LIMIT', limit: dailyLimit() }, 429)

  const date = today()
  const snap = await snapshot(supabase, user.id, date)
  const messages: ChatMessage[] = [
    { role: 'system', content: systemPrompt(date, false, snap.categories.map((c) => c.name)) },
    ...ws.messages.slice(-6).map((m): ChatMessage => ({ role: m.role, content: m.content })),
    { role: 'user', content: question },
  ]
  const cards: Card[] = []
  try {
    for (let round = 0; round < maxRounds; round++) {
      const result = await chatRound(messages, round < maxRounds - 1)
      if (result.type === 'answer') {
        const saved = await supabase.rpc('save_assistant_turn', { p: { request_id: input.request_id, question, answer: result.answer, cards } })
        return financeJson({ answer: result.answer, cards, saved: !saved.error })
      }
      messages.push(result.message)
      for (const call of result.message.tool_calls) {
        const output = runTool(call.function.name, parseArguments(call.function.arguments), snap)
        for (const card of output.cards) if (cards.length < 8) cards.push(card)
        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(output.output).slice(0, 8000) })
      }
    }
  } catch (problem) {
    return financeJson({ error: 'ASSISTANT_UPSTREAM_FAILED', detail: problem instanceof UpstreamError ? problem.message : undefined }, 502)
  }
  return financeJson({ error: 'ASSISTANT_UPSTREAM_FAILED' }, 502)
}
