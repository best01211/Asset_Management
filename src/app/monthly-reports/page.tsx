import Link from 'next/link'
import { connectedNavigation, demoNavigation } from '@/lib/finance-navigation'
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
      <aside className="sidebar">
        <Link className="brand" href={demo ? '/demo' : '/'}>
          <span>₩</span>
          <strong>자산 관리</strong>
        </Link>
        <nav aria-label="메인 메뉴">
          {(demo ? demoNavigation : connectedNavigation).map(([href, mark, label]) => (
            <Link href={href} key={href} aria-current={label === '결산·보고서' ? 'page' : undefined}>
              <span aria-hidden="true">{mark}</span>
              <span>{label}</span>
            </Link>
          ))}
        </nav>
      </aside>
      <main className="content">
        <Reports demo={demo} />
      </main>
    </div>
  )
}
