import type { Metadata } from 'next'
import { createClient } from '@/lib/supabase/server'
import { purchaseOptions } from '@/lib/supabase/purchase-options'
import type { PurchaseOptions } from '@/lib/supabase/purchase-options'
import FinancePage from '../finance-page'
import RecoveryWorkspace from './recovery-workspace'

export const metadata: Metadata = { title: '알림 복구 | 개인 금융 관리' }

async function connectedOptions(): Promise<PurchaseOptions | string> {
  const supabase = await createClient()
  if (!supabase) return 'Supabase 연결이 설정되지 않았습니다. 샘플로 복구 흐름을 확인할 수 있습니다.'

  const { data: session, error: authError } = await supabase.auth.getUser()
  if (authError || !session.user) return '연결된 알림을 보려면 인증된 사용자 세션이 필요합니다.'

  return (await purchaseOptions(supabase, session.user.id)) ?? '계좌와 카테고리를 불러오지 못했습니다. 페이지를 다시 열어 주세요.'
}

export default async function NotificationRecoveryPage({
  searchParams,
}: { searchParams: Promise<{ mode?: string | string[] }> }) {
  const connected = (await searchParams).mode === 'connected'
  const options = connected ? await connectedOptions() : { accounts: [], categories: [] }

  return (
    <FinancePage demo={!connected} current="transactions" title="알림 복구"
      description="처리하지 못한 결제 알림을 확인하고 대기 거래로 보냅니다."
      actions={<a className="button outline" href={connected ? '/notification-recovery' : '/notification-recovery?mode=connected'}>
        {connected ? '샘플 보기' : '연결된 알림 보기'}
      </a>}
      links={[[connected ? '/transactions?tab=review' : '/transactions?mode=demo&tab=review', '거래 검토']]}>
      {typeof options === 'string'
        ? <section className="panel" aria-label="연결 상태"><p>{options}</p></section>
        : <RecoveryWorkspace connected={connected} initialAccounts={options.accounts} initialCategories={options.categories}
          initialCards={'cards' in options ? options.cards ?? [] : []} />}
    </FinancePage>
  )
}
