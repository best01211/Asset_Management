export const connectedNavigation = [
  ['/card-statements', '▤', '카드 명세서·납부'],
  ['/', '◫', '금융 현황'], ['/transactions', '≡', '거래'], ['/budgets', '◔', '월별 예산'],
  ['/recurring-payments', '↻', '정기 결제'], ['/account-balances', '▣', '계좌 잔액'], ['/investments', '↗', '투자·외화'], ['/card-installments', '↗', '카드 할부 계획'],
  ['/card-benefits', '◇', '카드 혜택'], ['/ledger-summary', '▤', '확정 원장'], ['/monthly-reports', '▤', '결산·보고서'],
] as const

export const demoNavigation = [
  ['/card-statements?mode=demo', '▤', '카드 명세서·납부'],
  ['/demo', '◫', '금융 현황'], ['/transactions?mode=demo', '≡', '거래'],
  ['/demo/budgets', '◔', '예산'], ['/recurring-payments?mode=demo', '↻', '정기 결제'], ['/demo/accounts', '▣', '계좌·카드'],
  ['/card-benefits?mode=demo', '◇', '카드 혜택'],
  ['/investments?mode=demo', '↗', '투자·외화'], ['/monthly-reports?mode=demo', '▤', '결산·보고서'],
] as const
