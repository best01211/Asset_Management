import Link from 'next/link'
import type { ReactNode } from 'react'
import { navigation } from '@/lib/finance-navigation'
import type { NavId } from '@/lib/finance-navigation'

export default function FinanceSidebar({ demo = false, current, children }: { demo?: boolean; current: NavId; children?: ReactNode }) {
  return <aside className="sidebar">
    <Link className="brand" href={demo ? '/demo' : '/'} aria-label="자산 관리"><span aria-hidden="true">₩</span><strong>자산 관리</strong></Link>
    <nav aria-label="메인 메뉴">{navigation(demo).map((item) =>
      <Link key={item.id} href={item.href} aria-current={item.id === current ? 'page' : undefined}>
        <span aria-hidden="true">{item.mark}</span><span>{item.label}</span>
      </Link>)}</nav>
    {children}
  </aside>
}
