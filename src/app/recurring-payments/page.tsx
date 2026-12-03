import type { Metadata } from 'next'
import DemoSchedule from './demo-schedule'
import FinanceSidebar from '../finance-sidebar'
import { today } from '@/lib/local-finance'
import { isBudgetMonth } from '@/lib/monthly-budget'
import Workspace from './workspace'
import '../dashboard.css'
import './recurring.css'

export const metadata: Metadata = { title: '정기 결제 | 개인 금융 관리' }

export default async function RecurringPage({ searchParams }: {
  searchParams: Promise<{ mode?: string; month?: string; id?: string; occurrence?: string }>
}) {
  const query = await searchParams
  const demo = query.mode === 'demo'
  const month = isBudgetMonth(query.month) && query.month <= '9997-12' ? query.month : today().slice(0, 7)
  const service = typeof query.id === 'string' ? query.id : ''
  const occurrence = typeof query.occurrence === 'string' ? query.occurrence : ''
  return <div className="shell demo-dashboard recurring-shell">
    <FinanceSidebar demo={demo} current="recurring" />
    <main className="content">{demo ? <DemoSchedule month={month} service={service} /> : <Workspace key={month + '/' + service + '/' + occurrence} month={month}
      initialService={service} initialOccurrence={occurrence} />}</main>
  </div>
}
