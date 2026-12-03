import type { ReactNode } from 'react'
import type { NavId } from '@/lib/finance-navigation'
import FinanceSidebar from './finance-sidebar'
import './dashboard.css'

// Shared frame for the smaller connected screens that used to have their own top bar.
export default function FinancePage({ demo = false, current, title, description, actions, links = [], children }: {
  demo?: boolean
  current: NavId
  title: string
  description?: string
  actions?: ReactNode
  links?: [href: string, label: string][]
  children: ReactNode
}) {
  return <div className="shell demo-dashboard legacy-shell">
    <FinanceSidebar demo={demo} current={current} />
    <main className="content">
      <div className="section-heading recovery-heading">
        <div>
          <h1>{title}</h1>
          {description && <p>{description}</p>}
        </div>
        <div className="row-actions legacy-actions">
          {demo && <span className="badge">샘플 데이터</span>}
          {actions}
        </div>
      </div>
      {links.length > 0 && <nav className="legacy-links" aria-label="관련 화면">
        {links.map(([href, label]) => <a key={href} href={href}>{label}</a>)}
      </nav>}
      {children}
    </main>
  </div>
}

export function SampleNotice({ children, href, label }: { children: ReactNode; href: string; label: string }) {
  return <section className="panel" aria-label="샘플 안내">
    <p>{children}</p>
    <p><a className="button outline" href={href}>{label}</a></p>
  </section>
}
