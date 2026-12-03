import { Suspense } from 'react'
import FinanceSidebar from '../finance-sidebar'
import { createClient } from '@/lib/supabase/server'
import CardBenefits from './workspace'
import '../dashboard.css'
import '../investments/investments.css'
import '../card-statements/statements.css'
import './card-benefits.css'

export const metadata = { title: '카드 혜택 | 개인 금융 관리' }
export const dynamic = 'force-dynamic'

export default async function Page({ searchParams }: { searchParams: Promise<{ mode?: string }> }) {
  const { mode } = await searchParams
  const demo = mode === 'demo' || (mode !== 'connected' && !(await createClient()))
  return (
    <div className="shell demo-dashboard iv-shell">
      <FinanceSidebar demo={demo} current="benefits" />
      <main className="content">
        <Suspense fallback={<p role="status">카드 혜택을 불러오는 중입니다.</p>}>
          <CardBenefits demo={demo} />
        </Suspense>
      </main>
    </div>
  )
}
