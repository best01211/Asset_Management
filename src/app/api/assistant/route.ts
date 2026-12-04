import { NextRequest, NextResponse } from 'next/server'
import { cleanCards, systemPrompt, toolNames } from '@/lib/assistant'
import { assistantConfigured, chatRound, maxRounds, UpstreamError, type ChatMessage, type ToolCall } from '@/lib/assistant-gpt'
import { isUuid } from '@/lib/supabase/pending-expenses'
import { createClient } from '@/lib/supabase/server'

// AI finance assistant relay. The browser runs the tools on its own ledger data and sends back only their results;
// this route adds the system rules, calls GPT with the server-held key, and saves finished turns for connected users.

function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}
const dailyLimit = () => Math.max(1, Number(process.env.ASSISTANT_DAILY_LIMIT) || 30)
// Sample mode has no signed-in user, so it may spend the key only outside production unless explicitly enabled.
const demoAllowed = () => process.env.NODE_ENV !== 'production' || process.env.ASSISTANT_DEMO === 'on'
const seoulToday = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())

type Workspace = { messages: { role: 'user' | 'assistant'; content: string; cards: unknown; request_id: string; created_at: string; id: string }[]; asked_today: number }

async function session() {
  const supabase = await createClient()
  if (!supabase) return { response: reply({ error: 'SUPABASE_NOT_CONFIGURED' }, 503) }
  const { data: { user }, error } = await supabase.auth.getUser()
  if (error || !user) return { response: reply({ error: 'UNAUTHORIZED' }, 401) }
  return { supabase }
}

export async function GET() {
  const { supabase, response } = await session()
  if (!supabase) return response
  const { data, error } = await supabase.rpc('assistant_workspace')
  if (error) return reply({ error: 'ASSISTANT_WORKSPACE_FAILED' }, 500)
  const ws = data as Workspace
  return reply({ ...ws, limit: dailyLimit(), configured: assistantConfigured() })
}

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max

/** This turn's tool rounds so far: assistant tool calls each followed by one tool message per call, in order. */
function readSteps(value: unknown): ChatMessage[] | null {
  if (!Array.isArray(value) || value.length > maxRounds * 5) return null
  const out: ChatMessage[] = []
  let pending: string[] = []
  for (const step of value as Record<string, unknown>[]) {
    if (step?.role === 'assistant') {
      if (pending.length || !Array.isArray(step.tool_calls) || !step.tool_calls.length || step.tool_calls.length > 4) return null
      const calls: ToolCall[] = []
      for (const call of step.tool_calls as Record<string, unknown>[]) {
        const fn = call?.function as Record<string, unknown> | undefined
        if (!str(call?.id, 100) || !fn || !str(fn.name, 40) || !toolNames.has(fn.name) || !str(fn.arguments, 2000)) return null
        calls.push({ id: call.id, type: 'function', function: { name: fn.name, arguments: fn.arguments } })
      }
      pending = calls.map((c) => c.id)
      out.push({ role: 'assistant', content: str(step.content, 2000) ? step.content : null, tool_calls: calls })
    } else if (step?.role === 'tool') {
      if (!str(step.tool_call_id, 100) || pending[0] !== step.tool_call_id || !str(step.content, 8000)) return null
      pending.shift()
      out.push({ role: 'tool', tool_call_id: step.tool_call_id, content: step.content })
    } else return null
  }
  return pending.length ? null : out
}

function readHistory(value: unknown): ChatMessage[] {
  if (!Array.isArray(value)) return []
  return value.slice(-6).flatMap((m: Record<string, unknown>) =>
    (m?.role === 'user' || m?.role === 'assistant') && str(m.content, 4000) && m.content.trim() ? [{ role: m.role, content: m.content }] : [])
}

export async function POST(request: NextRequest) {
  let input: Record<string, unknown>
  try { input = await request.json() } catch { return reply({ error: 'INVALID_INPUT' }, 400) }
  if (!input || typeof input !== 'object') return reply({ error: 'INVALID_INPUT' }, 400)

  if (input.action === 'clear') {
    const { supabase, response } = await session()
    if (!supabase) return response
    const { data, error } = await supabase.rpc('clear_assistant_messages')
    return error ? reply({ error: 'ASSISTANT_CLEAR_FAILED' }, 500) : reply(data)
  }
  if (input.action !== 'ask') return reply({ error: 'INVALID_INPUT' }, 400)

  const demo = input.mode === 'demo'
  const question = typeof input.question === 'string' ? input.question.trim() : ''
  const steps = readSteps(input.steps ?? [])
  const cards = cleanCards(input.cards ?? [])
  const categories = Array.isArray(input.categories) ? input.categories.filter((c): c is string => str(c, 40)).slice(0, 60) : []
  if (!isUuid(input.request_id) || !question || question.length > 500 || !steps || !cards) return reply({ error: 'INVALID_INPUT' }, 400)
  if (!assistantConfigured()) return reply({ error: 'ASSISTANT_NOT_CONFIGURED' }, 503)

  let history: ChatMessage[]
  let supabase: Awaited<ReturnType<typeof session>>['supabase']
  if (demo) {
    if (!demoAllowed()) return reply({ error: 'ASSISTANT_DEMO_DISABLED' }, 403)
    history = readHistory(input.history)
  } else {
    const s = await session()
    if (!s.supabase) return s.response
    supabase = s.supabase
    const { data, error } = await supabase.rpc('assistant_workspace')
    if (error) return reply({ error: 'ASSISTANT_WORKSPACE_FAILED' }, 500)
    const ws = data as Workspace
    if (ws.messages.some((m) => m.request_id === input.request_id)) return reply({ error: 'ASSISTANT_REQUEST_DONE' }, 409)
    if (steps.length === 0 && ws.asked_today >= dailyLimit()) return reply({ error: 'ASSISTANT_DAILY_LIMIT', limit: dailyLimit() }, 429)
    history = ws.messages.slice(-6).map((m) => ({ role: m.role, content: m.content }))
  }

  const rounds = steps.filter((s) => s.role === 'assistant').length
  const messages: ChatMessage[] = [
    { role: 'system', content: systemPrompt(seoulToday(), demo, categories) }, ...history, { role: 'user', content: question }, ...steps,
  ]
  let result
  try {
    result = await chatRound(messages, rounds < maxRounds - 1)
  } catch (problem) {
    return reply({ error: 'ASSISTANT_UPSTREAM_FAILED', detail: problem instanceof UpstreamError ? problem.message : undefined }, 502)
  }
  if (result.type === 'tools') return reply(result)
  if (supabase) {
    const { error } = await supabase.rpc('save_assistant_turn', { p: { request_id: input.request_id, question, answer: result.answer, cards } })
    if (error) return reply({ ...result, saved: false })
  }
  return reply({ ...result, saved: Boolean(supabase) })
}
