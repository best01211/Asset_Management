/** How this month's target budget is spent: installment bills counted this month (billed next month), the rest of the
 * confirmed spending, recurring payments still to come and what is left. The four amounts add up to the target. */
export function budgetSplit(target: bigint, spent: bigint, installment: bigint | null, scheduled: bigint) {
  const bills = installment ?? 0n
  const available = target - spent - scheduled
  const parts = [
    { key: 'installment', label: '다음 달 할부', amount: bills, known: installment !== null },
    { key: 'paid', label: '이번 달 결제', amount: spent - bills, known: true },
    { key: 'scheduled', label: '남은 정기 결제', amount: scheduled, known: true },
    { key: 'available', label: '가용 금액', amount: available, known: true },
  ]
  // Over the target the bar is the spending itself; each part's width never goes below zero.
  const positive = parts.reduce((sum, part) => sum + (part.amount > 0n ? part.amount : 0n), 0n)
  const base = positive > target ? positive : target
  return { available, parts: parts.map((part) => ({ ...part,
    width: base > 0n && part.amount > 0n ? Number(part.amount * 10000n / base) / 100 : 0 })) }
}
