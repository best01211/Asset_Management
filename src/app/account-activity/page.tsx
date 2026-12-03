import type { Metadata } from 'next'
import FinancePage from '../finance-page'
import AccountActivityWorkspace from './workspace'

export const metadata: Metadata = { title: '계좌 대조 및 거래 기록 | 개인 금융 관리' }

export default async function AccountActivityPage({
  searchParams,
}: { searchParams: Promise<{ purchase_id?: string | string[] }> }) {
  const purchaseId = (await searchParams).purchase_id
  return <FinancePage current="accounts" title="계좌 대조 및 거래 기록"
    links={[['/account-balances', '계좌 잔액'], ['/transactions?tab=review', '거래 검토']]}>
    <AccountActivityWorkspace purchaseId={typeof purchaseId === 'string' ? purchaseId : null} />
  </FinancePage>
}
