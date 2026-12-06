// Server only: turns public card benefit summaries into category rates with one chat-completions call per batch.
import { allMerchants, cleanBenefits, type CatalogBenefit } from './card-catalog'

export async function extractBenefits(cards: { card_id: number; name: string; summary: string }[], categories: string[]): Promise<Map<number, CatalogBenefit[]> | null> {
  if (!process.env.OPENAI_API_KEY || !cards.length) return null
  const model = process.env.OPENAI_MODEL || 'gpt-5-mini'
  const base = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '')
  const system = [
    '신용·체크카드 혜택 요약을 업종별 할인·적립·캐시백 비율로 정리한다.',
    '업종은 반드시 다음 목록의 이름 하나로 쓴다: ' + categories.join(', ') + '. 모든 가맹점에 주는 혜택은 "' + allMerchants + '"으로 쓴다.',
    '목록에 맞는 업종이 없는 혜택, 비율(%)이 없는 혜택(정액, 무료 이용, 마일리지 적립 단위 등)은 넣지 않는다.',
    '같은 카드에서 업종이 같으면 가장 높은 비율 하나만 넣는다. 요약에 없는 내용은 추측하지 않는다.',
    '응답은 JSON 하나: {"cards":[{"card_id":number,"benefits":[{"category":string,"rate_pct":number,"label":string}]}]}. label은 요약의 표현을 30자 이내로 줄인다.',
  ].join('\n')
  const user = JSON.stringify(cards.map((c) => ({ card_id: c.card_id, name: c.name, summary: c.summary })))
  const response = await fetch(base + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.OPENAI_API_KEY },
    body: JSON.stringify({
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      response_format: { type: 'json_object' },
      max_completion_tokens: 6000,
      ...(/^(gpt-5|o\d)/.test(model) ? { reasoning_effort: 'low' } : {}),
    }),
    signal: AbortSignal.timeout(90000),
  }).catch(() => null)
  if (!response?.ok) return null
  const body = (await response.json().catch(() => null)) as { choices?: { message?: { content?: string | null } }[] } | null
  let parsed: { cards?: { card_id?: unknown; benefits?: unknown }[] }
  try { parsed = JSON.parse(body?.choices?.[0]?.message?.content ?? '') } catch { return null }
  const ids = new Set(cards.map((c) => c.card_id))
  const out = new Map<number, CatalogBenefit[]>()
  for (const c of parsed.cards ?? []) {
    const id = Number(c.card_id)
    if (ids.has(id)) out.set(id, cleanBenefits(c.benefits, categories))
  }
  return out
}
