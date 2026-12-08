import type { NextRequest } from 'next/server'
import { financeJson, requireFinanceUser } from '@/lib/finance-api'
import { clip, pathOnly } from '@/lib/error-report'

/** Browser errors from the signed-in user, written to the Vercel logs. Nothing is stored in the database. */
export async function POST(request: NextRequest) {
  const text = await request.text().catch(() => '')
  if (text.length > 4000) return financeJson({ error: 'TOO_LARGE' }, 413)
  let input: Record<string, unknown> | null = null
  try { input = JSON.parse(text) } catch { return financeJson({ error: 'INVALID_JSON' }, 400) }
  const message = clip(input?.message, 500)
  if (!message) return financeJson({ error: 'INVALID_INPUT' }, 400)
  const { response } = await requireFinanceUser()
  if (response) return response
  console.error(JSON.stringify({
    type: 'client_error', source: clip(input?.source, 40), digest: clip(input?.digest, 100), message,
    path: typeof input?.path === 'string' ? pathOnly(input.path) : undefined,
  }))
  return financeJson({ logged: true })
}
