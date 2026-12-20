import type { NextRequest } from 'next/server'
import { financeJson, requireFinanceUser } from '@/lib/finance-api'

// The Android collector says it is still alive: every few hours from a background job, and when the app is opened
// or a payment notification arrives. If these stop for a day, the phone has put the app to sleep and payments are
// being missed; GET /api/mobile/collection-status and the web tell the user. The answer is that status, so the app
// learns it without a second call.
export async function POST(request: NextRequest) {
  let b: Record<string, unknown> | null
  try { b = await request.json() } catch { return financeJson({ error: 'INVALID_JSON' }, 400) }
  if (!b || typeof b.device_id !== 'string' || !b.device_id.trim() || b.device_id.length > 100
    || typeof b.listener_enabled !== 'boolean'
    || (b.app_version != null && (typeof b.app_version !== 'string' || b.app_version.length > 50))) {
    return financeJson({ error: 'INVALID_INPUT' }, 400)
  }
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response

  const recorded = await supabase.rpc('record_device_heartbeat', {
    p_device_id: b.device_id.trim(), p_listener_enabled: b.listener_enabled, p_app_version: b.app_version ?? null,
  })
  if (recorded.error?.code.startsWith('22')) return financeJson({ error: 'INVALID_INPUT' }, 400)
  if (recorded.error) return financeJson({ error: 'HEARTBEAT_FAILED' }, 500)
  const status = await supabase.rpc('notification_collection_status')
  if (status.error) return financeJson({ error: 'COLLECTION_STATUS_FAILED' }, 500)
  return financeJson(status.data)
}
