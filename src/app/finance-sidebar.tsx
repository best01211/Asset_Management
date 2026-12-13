import Link from 'next/link'
import type { ReactNode } from 'react'
import type { NavId } from '@/lib/finance-navigation'
import SidebarNav from './sidebar-nav'
import SidebarToggle from './sidebar-toggle'

export default function FinanceSidebar({ demo = false, current, children }: { demo?: boolean; current: NavId; children?: ReactNode }) {
  return <aside className="sidebar finance-sidebar">
    <div className="sidebar-head">
      <Link className="brand" href={demo ? '/demo' : '/'} aria-label="자산 관리"><span className="brand-art" aria-hidden="true" /><strong>자산 관리</strong></Link>
      <SidebarToggle />
    </div>
    <SidebarNav demo={demo} current={current} />
    {children}
  </aside>
}
