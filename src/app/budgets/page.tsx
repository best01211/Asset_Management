import type { Metadata } from 'next'
import FinanceSidebar from '../finance-sidebar'
import { today } from '@/lib/local-finance'
import { isBudgetMonth } from '@/lib/monthly-budget'
import { createClient } from '@/lib/supabase/server'
import BudgetWorkspace from './workspace'
import '../dashboard.css'
import './budgets.css'

export const metadata: Metadata = { title: '월별 예산 | 개인 금융 관리' }

export default async function BudgetsPage({ searchParams }: { searchParams: Promise<{ month?: string; mode?: string }> }) {
  const query = await searchParams
  const demo = query.mode === 'demo' || (query.mode !== 'connected' && !await createClient())
  const month = isBudgetMonth(query.month) ? query.month : today().slice(0, 7)
  return <div className="shell demo-dashboard budget-shell">
    <FinanceSidebar current="budgets" />
    <main className="content"><BudgetWorkspace key={month} month={month} demo={demo} /></main>
  </div>
}
