import type { Book } from './investment-book'
export type Bucket = { id?: string; name: string; amount_minor: string; count?: number }
export type Balance = { id?: string; name: string; kind: 'asset' | 'liability'; balance_minor: string | null }
export type Snapshot = {
  movements?: { account_id: string; kind: string; amount: string }[]
  category_counts?: Record<string, number>
  income?: Bucket[]
  opening?: Balance[]
  investment?: Book
  openingInvestment?: Book
  months?: { month: string; snapshot: Snapshot; version: number }[]
  policy?: number
  statements?: Statement[]
  ledger: {
    spending_minor: string
    gross_spending_minor: string
    refund_minor: string
    fee_minor: string
    categories: Bucket[]
  }
  budget: {
    total: { amount_minor: string | null } | null
    /** Budgets are set per group; closings saved before groups had budgets only list categories. */
    groups?: { name: string; amount_minor: string | null; spent_minor: string }[]
    categories: { name: string; amount_minor: string | null; spent_minor: string }[]
  }
  accounts: Balance[]
  known_net_assets_minor: string | null
  unknown_balance_count: number
}

export type Statement = {
  card: string
  billed_minor: string
  benefit_minor: string | null
  paid_minor: string
  remaining_minor: string
}
export type DataRow = [string, string, string]

export function closingBasis(version: number | null) {
  return version === null ? '최신 거래 기준' : '확정 당시 기준 · v' + version
}

export function reportRows(snapshot: Snapshot, version: number | null) {
  const rows: DataRow[] = [
    ['기준', closingBasis(version), version === null ? '초안' : '확정본'],
    ['지출', '확정 순지출', snapshot.ledger.spending_minor],
    ['지출', '구매액', snapshot.ledger.gross_spending_minor],
    ['지출', '환불', snapshot.ledger.refund_minor],
    ['지출', '이체 수수료', snapshot.ledger.fee_minor],
    ['예산', '전체 예산', snapshot.budget.total?.amount_minor ?? '미설정'],
    ['잔액', '확인 가능한 원화 순자산', snapshot.known_net_assets_minor ?? '미확인'],
    ['잔액', '미확인 계좌 수', String(snapshot.unknown_balance_count)],
  ]
  for (const category of snapshot.ledger.categories)
    rows.push(['카테고리 지출', category.name, category.amount_minor])
  if (snapshot.budget.groups) {
    for (const group of snapshot.budget.groups) rows.push(['대분류 예산', group.name, group.amount_minor ?? '미설정'])
  } else {
    for (const category of snapshot.budget.categories) rows.push(['카테고리 예산', category.name, category.amount_minor ?? '미설정'])
  }
  for (const account of snapshot.accounts)
    rows.push([
      account.kind === 'asset' ? '자산 잔액' : '부채 잔액',
      account.name,
      account.balance_minor ?? '미확인',
    ])
  if (!snapshot.statements) rows.push(['카드 명세서', '결산 당시 자료', '미보관'])
  for (const item of snapshot.statements ?? []) {
    rows.push(
      ['카드 명세서', item.card + ' 청구', item.billed_minor],
      ['카드 명세서', item.card + ' 납부', item.paid_minor],
      ['카드 명세서', item.card + ' 미납', item.remaining_minor],
      ['카드 명세서', item.card + ' 실제 혜택', item.benefit_minor ?? '미확인'],
    )
  }
  return rows
}
