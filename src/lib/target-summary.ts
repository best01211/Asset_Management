import { readDemoFinance, demoTargets } from './local-finance'

/** Net spending for one target over a period; `amount_minor` is a decimal string. */
export type TargetTotal = { id: string; name: string; sort_order: number; is_default: boolean; amount_minor: string; count: number }
export type TargetSummary = { from: string; until: string; total_minor: string; targets: TargetTotal[] }

/** First day of the period and the first day after it, for a month (YYYY-MM) or a year (YYYY). */
export function periodBounds(period: string) {
  if (period.length === 4) return { from: period + '-01-01', until: String(Number(period) + 1) + '-01-01' }
  const [year, month] = period.split('-').map(Number)
  const next = month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`
  return { from: period + '-01', until: next + '-01' }
}

/** The demo's approved purchases per target; purchases without a target count for the default one. */
export function demoTargetSummary(period: string): TargetSummary {
  const f = readDemoFinance(localStorage)
  const targets = f.targets ?? demoTargets()
  const fallback = targets.find((item) => item.isDefault) ?? targets[0]
  const totals = new Map(targets.map((item) => [item.id, { amount: 0n, count: 0 }]))
  for (const p of f.purchases) {
    if (p.status !== 'approved' || !p.date.startsWith(period)) continue
    const entry = totals.get(targets.some((item) => item.id === p.targetId) ? p.targetId! : fallback.id)!
    entry.amount += BigInt(Math.round(p.amount))
    entry.count += 1
  }
  const rows = targets.map((item, index) => ({
    id: item.id, name: item.name, sort_order: (index + 1) * 10, is_default: Boolean(item.isDefault),
    amount_minor: String(totals.get(item.id)!.amount), count: totals.get(item.id)!.count,
  }))
  return { ...periodBounds(period), total_minor: String(rows.reduce((sum, row) => sum + BigInt(row.amount_minor), 0n)), targets: rows }
}

export async function readTargetSummary(demo: boolean, period: string): Promise<TargetSummary | null> {
  if (demo) return demoTargetSummary(period)
  const response = await fetch('/api/spending-targets/summary?' + new URLSearchParams({ period }), { cache: 'no-store' })
  return response.ok ? response.json() : null
}
