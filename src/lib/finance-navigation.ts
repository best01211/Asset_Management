// One menu definition for every sidebar. `demo: null` means the screen has no sample mode yet.
export type NavId =
  | 'home' | 'assets' | 'goals' | 'transactions' | 'income' | 'budgets' | 'recurring' | 'accounts' | 'statements' | 'installments'
  | 'benefits' | 'investments' | 'ledger' | 'reports' | 'settings'
  | 'assistant' // Opened from the floating button, not listed in the menu.

type NavEntry = { id: NavId; mark: string; label: string; href: string; demo: string | null; demoLabel?: string }

const entries: NavEntry[] = [
  { id: 'home', mark: '◫', label: '금융 현황', href: '/', demo: '/demo' },
  { id: 'assets', mark: '⊞', label: '자산·부채', href: '/assets', demo: '/assets?mode=demo' },
  { id: 'goals', mark: '◎', label: '목표·저축', href: '/goals', demo: '/goals?mode=demo' },
  { id: 'transactions', mark: '≡', label: '거래', href: '/transactions', demo: '/transactions?mode=demo' },
  { id: 'income', mark: '↓', label: '수입', href: '/income', demo: '/income?mode=demo' },
  { id: 'budgets', mark: '◔', label: '월별 예산', href: '/budgets', demo: '/demo/budgets' },
  { id: 'recurring', mark: '↻', label: '정기 결제', href: '/recurring-payments', demo: '/recurring-payments?mode=demo' },
  { id: 'accounts', mark: '▣', label: '계좌 잔액', href: '/account-balances', demo: '/demo/accounts', demoLabel: '계좌·카드' },
  { id: 'statements', mark: '▥', label: '카드 명세서·납부', href: '/card-statements', demo: '/card-statements?mode=demo' },
  { id: 'installments', mark: '◷', label: '카드 할부', href: '/card-installments', demo: '/card-installments?mode=demo' },
  { id: 'benefits', mark: '◇', label: '카드 혜택', href: '/card-benefits', demo: '/card-benefits?mode=demo' },
  { id: 'investments', mark: '↗', label: '투자·외화', href: '/investments', demo: '/investments?mode=demo' },
  { id: 'ledger', mark: '▤', label: '확정 원장', href: '/ledger-summary', demo: '/ledger-summary?mode=demo' },
  { id: 'reports', mark: '▦', label: '결산·보고서', href: '/monthly-reports', demo: '/monthly-reports?mode=demo' },
  { id: 'settings', mark: '⚙', label: '설정', href: '/finance-settings', demo: null },
]

export type NavItem = { id: NavId; mark: string; label: string; href: string }

export function navigation(demo: boolean): NavItem[] {
  return entries.flatMap((entry) => {
    const href = demo ? entry.demo : entry.href
    return href ? [{ id: entry.id, mark: entry.mark, label: (demo && entry.demoLabel) || entry.label, href }] : []
  })
}

// The sidebar shows the menu in a few groups so it stays short; only the group of the open screen is expanded.
// Account and settings screens sit apart at the bottom.
const groups: { label: string; mark: string; ids: NavId[] }[] = [
  { label: '금융 현황', mark: '◫', ids: ['home'] },
  { label: '거래·수입', mark: '≡', ids: ['transactions', 'income'] },
  { label: '예산', mark: '◔', ids: ['budgets', 'recurring'] },
  { label: '자산', mark: '⊞', ids: ['assets', 'goals', 'investments'] },
  { label: '카드', mark: '▥', ids: ['statements', 'installments', 'benefits'] },
  { label: '보고서', mark: '▦', ids: ['reports', 'ledger'] },
]
const footer: NavId[] = ['accounts', 'settings']

export type NavGroup = { label: string; mark: string; items: NavItem[] }

export function navigationGroups(demo: boolean): { groups: NavGroup[]; footer: NavItem[] } {
  const items = new Map(navigation(demo).map((item) => [item.id, item]))
  const pick = (ids: NavId[]) => ids.flatMap((id) => items.get(id) ?? [])
  return {
    groups: groups.map((group) => ({ label: group.label, mark: group.mark, items: pick(group.ids) })).filter((group) => group.items.length),
    footer: pick(footer),
  }
}
