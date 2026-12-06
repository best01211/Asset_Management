import type { ReactNode } from 'react'

// One page header for every screen: a small source line, the page title, and the page's main buttons on the right.
export default function PageHeader({ title, meta, children }: { title: ReactNode; meta?: ReactNode; children?: ReactNode }) {
  return <header className="page-header">
    <div>
      {meta && <small>{meta}</small>}
      <h1>{title}</h1>
    </div>
    {children && <div className="page-header-tools">{children}</div>}
  </header>
}

// The row of headline numbers under the header: the first figure is the largest.
export function SummaryStrip({ label, items }: { label: string; items: { label: string; value: ReactNode; note?: ReactNode }[] }) {
  return <section className="summary-strip" aria-label={label}>
    {items.map((item) => <div key={item.label}>
      <span>{item.label}</span>
      <strong>{item.value}</strong>
      {item.note && <small>{item.note}</small>}
    </div>)}
  </section>
}
