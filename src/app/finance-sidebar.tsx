import Link from 'next/link'
import type { ReactNode } from 'react'
import type { NavId } from '@/lib/finance-navigation'
import SidebarNav from './sidebar-nav'

export default function FinanceSidebar({ demo = false, current, children }: { demo?: boolean; current: NavId; children?: ReactNode }) {
  return <aside className="sidebar">
    <Link className="brand" href={demo ? '/demo' : '/'} aria-label="자산 관리"><span aria-hidden="true">₩</span><strong>자산 관리</strong></Link>
    <SidebarNav demo={demo} current={current} />
    {children}
  </aside>
}
