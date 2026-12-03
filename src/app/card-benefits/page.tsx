import Link from 'next/link'
import { Suspense } from 'react'
import { connectedNavigation, demoNavigation } from '@/lib/finance-navigation'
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
      <aside className="sidebar">
        <Link className="brand" href={demo ? '/demo' : '/'}>
          <span>₩</span>
          <strong>자산 관리</strong>
        </Link>
        <nav aria-label="메인 메뉴">
          {(demo ? demoNavigation : connectedNavigation).map(([href, mark, label]) => (
            <Link href={href ?? '#'} key={label} aria-current={label === '카드 혜택' ? 'page' : undefined}>
              <span aria-hidden="true">{mark}</span>
              <span>{label}</span>
            </Link>
          ))}
        </nav>
      </aside>
      <main className="content">
        <Suspense fallback={<p role="status">카드 혜택을 불러오는 중입니다.</p>}>
          <CardBenefits demo={demo} />
        </Suspense>
      </main>
    </div>
  )
}
