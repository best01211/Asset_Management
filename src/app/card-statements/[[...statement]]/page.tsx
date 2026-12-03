import { notFound } from 'next/navigation'
import FinanceSidebar from '../../finance-sidebar'
import { createClient } from '@/lib/supabase/server'
import Statements from '../workspace'
import '../../dashboard.css'
import '../../investments/investments.css'
import '../statements.css'
export const metadata = { title: '카드 명세서·납부 | 개인 금융 관리' }
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ statement?: string[] }>
  searchParams: Promise<{ mode?: string }>
}) {
  const { statement = [] } = await params,
    { mode } = await searchParams
  if (statement.length > 1) notFound()
  const demo = mode === 'demo' || (mode !== 'connected' && !(await createClient()))
  return (
    <div className="shell demo-dashboard iv-shell">
      <FinanceSidebar demo={demo} current="statements" />
      <main className="content">
        <Statements demo={demo} detail={statement[0]} />
      </main>
    </div>
  )
}
