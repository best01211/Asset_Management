import type { Metadata } from 'next'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/server'
import FinanceSidebar from '../finance-sidebar'
import { monthEnd } from '@/lib/home-dates'
import { isBudgetMonth } from '@/lib/monthly-budget'
import { defaultRange } from '@/lib/transaction-history'
import TransactionsWorkspace from './workspace'
import SettingsWindow from '../settings-window'
import PageHeader from '../page-header'
import '../dashboard.css'
import './transactions.css'

export const metadata: Metadata = { title: '거래 | 개인 금융 관리' }

export default async function TransactionsPage({ searchParams }: {
  searchParams: Promise<{ tab?: string; id?: string; mode?: string; month?: string; category?: string; year?: string; type?: string }>
}) {
  const query = await searchParams
  const demo = query.mode === 'demo' || (query.mode !== 'connected' && !await createClient())
  const range = isBudgetMonth(query.month)
    ? { from: query.month + '-01', to: monthEnd(query.month + '-01') } : query.year && /^\d{4}$/.test(query.year) && query.year>='1900' && query.year<='9998' ? {from:query.year+'-01-01',to:query.year+'-12-31'} : defaultRange()
  return <div className="shell demo-dashboard transactions-shell">
    <FinanceSidebar demo={demo} current="transactions" />
    <main className="content">
      <PageHeader title="거래" meta={(demo ? '브라우저 샘플' : '확정 원장') + ' · ' + range.from + ' ~ ' + range.to}>
        <Link className="button outline" href={demo ? '/income?mode=demo' : '/income'}>수입 기록</Link><SettingsWindow demo={demo} />
      </PageHeader>
      <TransactionsWorkspace demo={demo} explicitConnected={query.mode === 'connected'} tab={query.tab === 'review' ? 'review' : 'history'}
        reviewId={typeof query.id === 'string' ? query.id : undefined}
        range={range} initialType={query.type==='income'||query.type==='expense'?query.type:''} category={typeof query.category === 'string' ? query.category : ''} />
    </main>
  </div>
}
