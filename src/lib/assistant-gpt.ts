// Server only: imported by the assistant API route.
import { toolNames, toolSpecs } from './assistant'

// One chat-completions round with the assistant's tools. The API key stays on the server.
export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }
export type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } }
export type Round = { type: 'tools'; message: { role: 'assistant'; content: string | null; tool_calls: ToolCall[] } } | { type: 'answer'; answer: string }

export const maxRounds = 4

export function assistantConfigured() {
  return Boolean(process.env.OPENAI_API_KEY)
}

export class UpstreamError extends Error {}

export async function chatRound(messages: ChatMessage[], allowTools: boolean): Promise<Round> {
  const model = process.env.OPENAI_MODEL || 'gpt-5-mini'
  const base = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '')
  const reasoning = /^(gpt-5|o\d)/.test(model)
  const response = await fetch(base + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.OPENAI_API_KEY },
    body: JSON.stringify({
      model, messages,
      tools: toolSpecs.map((spec) => ({ type: 'function', function: spec })),
      tool_choice: allowTools ? 'auto' : 'none',
      max_completion_tokens: 2000,
      ...(reasoning ? { reasoning_effort: 'low' } : {}),
      // Answers sit above number cards, so the text should stay short.
      ...(/^gpt-5/.test(model) ? { verbosity: 'low' } : {}),
    }),
    signal: AbortSignal.timeout(45000),
  }).catch(() => { throw new UpstreamError('OPENAI_UNREACHABLE') })
  if (!response.ok) throw new UpstreamError('OPENAI_' + response.status)
  const body = await response.json().catch(() => null) as { choices?: { message?: { content?: string | null; tool_calls?: ToolCall[] } }[] } | null
  const message = body?.choices?.[0]?.message
  if (!message) throw new UpstreamError('OPENAI_EMPTY')
  const calls = (message.tool_calls ?? []).filter((call) => call?.type === 'function' && toolNames.has(call.function?.name)).slice(0, 4)
  if (allowTools && calls.length) return { type: 'tools', message: { role: 'assistant', content: message.content ?? null, tool_calls: calls } }
  const answer = (message.content ?? '').trim()
  if (!answer) throw new UpstreamError('OPENAI_EMPTY')
  return { type: 'answer', answer: answer.slice(0, 4000) }
}
