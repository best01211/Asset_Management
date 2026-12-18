import { demoMonthlyPayments, demoTotalBudget, installmentBudgetBills, installmentBudgetShift, readDemoFinance, storageKey, today, type Finance } from '@/lib/local-finance'
import { monthsBefore } from '@/lib/home-dates'
import type { BudgetWorkspaceData, MonthlyBudget } from '@/lib/monthly-budget'
import type { Allocation } from './editors'

/** The demo keeps one set of group budgets, which applies to the current month. */
function monthBudget(f: Finance, month: string, current: boolean): MonthlyBudget {
  const spent = new Map<string, bigint>()
  for (const p of f.purchases) {
    if (p.status === 'approved' && p.date.startsWith(month)) spent.set(p.categoryId, (spent.get(p.categoryId) ?? 0n) + BigInt(Math.round(p.amount)))
  }
  for (const [id, amount] of installmentBudgetShift(f, month)) spent.set(id, (spent.get(id) ?? 0n) + amount)
  const categories = f.categories.map((c) => ({
    category_id: c.id, name: c.name, group_id: c.groupId, is_active: true,
    spent_minor: String(spent.get(c.id) ?? 0n), amount_minor: null, version: null,
  }))
  const groups = f.groups.map((g, index) => ({
    group_id: g.id, name: g.name, sort_order: (index + 1) * 10,
    spent_minor: String(categories.filter((c) => c.group_id === g.id).reduce((sum, c) => sum + BigInt(c.spent_minor), 0n)),
    amount_minor: current && g.budget != null ? String(g.budget) : null, version: current && g.budget != null ? 1 : null,
  }))
  return {
    month,
    spent_minor: String(categories.reduce((sum, c) => sum + BigInt(c.spent_minor), 0n)),
    installment_minor: String(installmentBudgetBills(f, month)),
    total: current ? { amount_minor: String(demoTotalBudget(f)), version: 1 } : null,
    groups, categories,
  }
}

export function demoBudgetWorkspace(month: string): BudgetWorkspaceData {
  const f = readDemoFinance(localStorage)
  const date = today()
  const current = monthBudget(f, month, date.startsWith(month))
  const previousMonth = monthsBefore(month + '-01', 1).slice(0, 7)
  const pending = f.purchases.filter((p) => p.status === 'pending')
  const daily = new Map<string, bigint>()
  for (const p of f.purchases) {
    if (p.status !== 'approved' || !(p.date.startsWith(month) || p.date.startsWith(previousMonth))) continue
    for (const key of [p.date + '|', p.date + '|' + p.categoryId]) daily.set(key, (daily.get(key) ?? 0n) + BigInt(Math.round(p.amount)))
  }
  return {
    ...current,
    today: date,
    previous: monthBudget(f, previousMonth, false),
    pending: { count: pending.length, won_minor: String(pending.reduce((sum, p) => sum + BigInt(Math.round(p.amount)), 0n)), duplicate_count: 0, foreign_count: 0 },
    scheduled: demoMonthlyPayments(f, month).remaining.map((item) => ({
      id: item.id, service_id: item.id, due_on: item.due, name: item.name, category_id: null,
      account_name: null, currency: 'KRW', remaining_minor: String(item.amount),
    })),
    daily: [...daily].map(([key, amount]) => {
      const [day, category] = key.split('|')
      return { day, category_id: category || null, amount_minor: String(amount), variable_minor: String(amount), variable_day: amount > 0n }
    }),
  }
}

export function saveDemoBudgets(changes: Allocation[]) {
  const f = readDemoFinance(localStorage)
  const total = changes.find((change) => change.group_id === null)
  const next: Finance = {
    ...f,
    ...(total ? { totalBudget: total.amount_minor == null ? null : Number(total.amount_minor) } : {}),
    groups: f.groups.map((g) => {
      const change = changes.find((item) => item.group_id === g.id)
      return change ? { ...g, budget: change.amount_minor == null ? null : Number(change.amount_minor) } : g
    }),
  }
  localStorage.setItem(storageKey, JSON.stringify(next))
}
