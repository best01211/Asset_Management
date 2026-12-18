import { budgetSplit } from '@/lib/budget-split'
import './budget-split-bar.css'

const won = (value: bigint) => value.toLocaleString('ko-KR') + '원'

export function BudgetSplitBar({ target, spent, installment, scheduled }: {
  target: bigint | null; spent: bigint | null; installment: bigint | null; scheduled: bigint | null
}) {
  if (target === null || spent === null || scheduled === null) return null
  const { available, parts } = budgetSplit(target, spent, installment, scheduled)
  return <div className="budget-split">
    <div className="budget-split-track" aria-hidden="true">
      {parts.map((part) => part.width > 0 && <span key={part.key} data-part={part.key} style={{ width: `${part.width}%` }} />)}
    </div>
    <dl className="budget-split-legend">{parts.map((part) => <div key={part.key} data-part={part.key}>
      <dt>{part.label}</dt>
      <dd>{!part.known ? '확인 불가' : part.key === 'available' && available < 0n
        ? <>0원 <span className="budget-split-over">초과 {won(-available)}</span></> : won(part.amount)}</dd>
    </div>)}</dl>
  </div>
}
