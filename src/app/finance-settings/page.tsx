import type { Metadata } from 'next'
import FinancePage from '../finance-page'
import FinanceSettings from './workspace'
import SettingsWindow from '../settings-window'

export const metadata: Metadata = { title: '계좌·카테고리 설정 | 개인 금융 관리' }

export default async function FinanceSettingsPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const initialOpen = (await searchParams).tab === 'categories'
  return <FinancePage current="settings" title="계좌·카테고리 설정"
    actions={<SettingsWindow label="카테고리·태그 관리" initialOpen={initialOpen} />}
    links={[['/category-rules', '가맹점 분류 규칙'], ['/card-benefits', '카드 혜택'], ['/account-balances', '계좌 잔액'], ['/budgets', '월별 예산']]}>
    <FinanceSettings />
  </FinancePage>
}
