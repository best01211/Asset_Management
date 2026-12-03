import type { Metadata } from 'next'
import FinancePage from '../finance-page'
import CategoryRules from './workspace'

export const metadata: Metadata = { title: '가맹점 분류 규칙 | 개인 금융 관리' }

export default function CategoryRulesPage() {
  return <FinancePage current="settings" title="가맹점 분류 규칙" links={[['/finance-settings', '계좌·카테고리 설정']]}>
    <CategoryRules />
  </FinancePage>
}
