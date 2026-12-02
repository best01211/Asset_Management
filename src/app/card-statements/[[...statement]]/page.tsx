import Link from 'next/link'
import { notFound } from 'next/navigation'
import { connectedNavigation, demoNavigation } from '@/lib/finance-navigation'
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
      <aside className="sidebar">
        <Link className="brand" href={demo ? '/demo' : '/'}>
          <span>₩</span>
          <strong>자산 관리</strong>
        </Link>
        <nav aria-label="메인 메뉴">
          {(demo ? demoNavigation : connectedNavigation).map(([href, mark, label]) => (
            <Link href={href} key={href} aria-current={label === '카드 명세서·납부' ? 'page' : undefined}>
              <span aria-hidden="true">{mark}</span>
              <span>{label}</span>
            </Link>
          ))}
        </nav>
      </aside>
      <main className="content">
        <Statements demo={demo} detail={statement[0]} />
      </main>
    </div>
  )
}
