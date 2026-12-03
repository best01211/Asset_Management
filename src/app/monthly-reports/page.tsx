import FinanceSidebar from '../finance-sidebar'
import { createClient } from '@/lib/supabase/server'
import Reports from './workspace'
import '../dashboard.css'
import '../investments/investments.css'
import './reports.css'
export const metadata = { title: '결산·보고서 | 개인 금융 관리' }
export default async function Page({ searchParams }: { searchParams: Promise<{ mode?: string }> }) {
  const { mode } = await searchParams
  const demo = mode === 'demo' || (mode !== 'connected' && !(await createClient()))
  return (
    <div className="shell demo-dashboard iv-shell mr-shell">
      <FinanceSidebar demo={demo} current="reports" />
      <main className="content">
        <Reports demo={demo} />
      </main>
    </div>
  )
}
