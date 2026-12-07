import type { Metadata } from 'next'
import { createClient } from '@/lib/supabase/server'
import FinancePage, { SampleNotice } from '../finance-page'
import OpeningBalances from './opening-balances'
import PaymentCards from './payment-cards'

export const metadata: Metadata = { title: '계좌 잔액 | 개인 금융 관리' }
export const dynamic = 'force-dynamic'

export default async function AccountBalancesPage({ searchParams }: { searchParams: Promise<{ mode?: string }> }) {
  const { mode } = await searchParams
  const demo = mode === 'demo' || (mode !== 'connected' && !(await createClient()))
  return <FinancePage demo={demo} current="accounts" title="계좌 잔액"
    description={demo ? undefined : '계좌별 시작 잔액과 확정 원장 잔액, 계좌에 연결된 카드를 관리합니다.'}
    links={demo ? [] : [['/account-activity', '계좌 대조 및 거래 기록'], ['/finance-settings', '계좌·카테고리 설정'], ['/ledger-summary', '확정 원장']]}>
    {demo ? <SampleNotice href="/demo/accounts" label="샘플 계좌·카드 열기">
      샘플 데이터의 계좌 잔액과 카드 사용액은 계좌·카드 화면에서 확인하고 수정할 수 있습니다.
    </SampleNotice> : <><PaymentCards /><OpeningBalances /></>}
  </FinancePage>
}
