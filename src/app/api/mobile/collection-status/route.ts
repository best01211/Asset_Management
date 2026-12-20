import { financeJson, requireFinanceUser } from '@/lib/finance-api'

// Whether payment notifications are still being collected, judged on the server from the app's heartbeats and the
// time of the last collected notification (24 hours for each):
// `collector_off` when no heartbeat came for a day, `no_notifications` when heartbeats come but no notification
// did, `ok` otherwise. The app compares this with what it sees on the phone itself.
export async function GET() {
  const { supabase, response } = await requireFinanceUser()
  if (!supabase) return response
  const { data, error } = await supabase.rpc('notification_collection_status')
  if (error) return financeJson({ error: 'COLLECTION_STATUS_FAILED' }, 500)
  return financeJson(data)
}
