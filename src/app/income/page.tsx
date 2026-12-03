import { Suspense } from 'react'
import { createClient } from '@/lib/supabase/server'
import FinanceSidebar from '../finance-sidebar'
import Income from './workspace'
import '../dashboard.css'
import '../investments/investments.css'
import '../card-statements/statements.css'
import '../assets/assets.css'
import '../goals/goals.css'
import './income.css'

export const metadata = { title: '수입 | 개인 금융 관리' }
export const dynamic = 'force-dynamic'

export default async function Page({ searchParams }: { searchParams: Promise<{ mode?: string }> }) {
  const { mode } = await searchParams
  const demo = mode === 'demo' || (mode !== 'connected' && !(await createClient()))
  return (
    <div className="shell demo-dashboard iv-shell">
      <FinanceSidebar demo={demo} current="income" />
      <main className="content">
        <Suspense fallback={<p role="status">수입을 불러오는 중입니다.</p>}>
          <Income demo={demo} />
        </Suspense>
      </main>
    </div>
  )
}
