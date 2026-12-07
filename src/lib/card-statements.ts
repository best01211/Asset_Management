export const kinds = ['일시불', '할부', '취소·환불', '청구 할인', '수수료·기타', '이월·조정'] as const
export type Line = {
  date: string
  merchant: string
  kind: (typeof kinds)[number]
  original: string
  amount: string
  round: string
  tx: string
  match?: string
  originalTx?: string
  outstanding?: string
}
export type Statement = {
  id: string
  card_id: string
  month: string
  due: string
  start: string
  end: string
  stage: 'estimate' | 'review' | 'confirmed'
  revision: number
  corrected?: boolean
  benefit?: string | null
  billed: string
  paid: string
  source: string
  bank_id: string
  items: Line[]
  hash: string
}
export type Payment = {
  id: string
  card_id: string
  bank: string
  date: string
  amount: string
  links: Record<string, string>
  method?: string
  memo?: string
  evidence?: string
}
export type AccountOption = { id: string; name: string; kind: 'asset' | 'liability' }
export type Workspace = {
  cycles: Pick<Statement, 'card_id' | 'month' | 'start' | 'end' | 'due' | 'bank_id'>[]
  accounts: AccountOption[]
  /** The account each credit card's bill is paid from, by card id. */
  settlements?: Record<string, string>
  rows: Statement[]
  payments: Payment[]
  history: Pick<Statement, 'month' | 'card_id' | 'billed' | 'paid'>[]
  installments: {
    purchase_id: string
    principal_minor: string | null
    fee_minor: string | null
    payment_number: number
    payment_count: number
    needs_review: boolean
  }[]
  future: string | null
}
export function cycleDates(data: Workspace, month: string, card: string) {
  const previous = data.cycles.find((c) => c.card_id === card)
  const shift = (date: string) => {
    if (!date || !previous) return ''
    const delta =
      (Number(month.slice(0, 4)) - Number(previous.month.slice(0, 4))) * 12 +
      Number(month.slice(5)) -
      Number(previous.month.slice(5))
    const target = monthOffset(date.slice(0, 7), delta)
    const end = new Date(Date.parse(monthOffset(target, 1) + '-01') - 86400000).getUTCDate()
    return target + '-' + String(Math.min(Number(date.slice(8)), end)).padStart(2, '0')
  }
  return {
    start: shift(previous?.start || ''),
    end: shift(previous?.end || ''),
    due: shift(previous?.due || ''),
    bank_id: previous?.bank_id || data.settlements?.[card] || '',
  }
}
export const sum = (values: string[]) => values.reduce((total, value) => total + BigInt(value), 0n)
export const won = (v: bigint | string) => BigInt(v).toLocaleString('ko-KR') + '원'
export const linesTotal = (s: Statement) => sum(s.items.map((i) => (i.amount === '-' ? '0' : i.amount)))
export const remaining = (s: Statement) => BigInt(s.billed) - BigInt(s.paid)
export const available = (p: Payment) => BigInt(p.amount) - sum(Object.values(p.links))
export const stageName = (s: Statement) =>
  s.stage === 'confirmed'
    ? s.corrected
      ? '확정 · 정정됨'
      : '확정'
    : s.stage === 'review'
      ? '파일 검토 중'
      : '예상'
export const verification = (s: Statement) =>
  s.stage !== 'confirmed'
    ? '검토 중'
    : !s.items.length
      ? '검증 불가'
      : linesTotal(s) !== BigInt(s.billed)
        ? '차이 발생'
        : s.items.some((i) => ['일시불', '할부', '취소·환불'].includes(i.kind) && !i.tx)
          ? '검토 중'
          : '일치'
export const paymentStatus = (s: Statement, date: string) =>
  s.stage !== 'confirmed'
    ? '확정 전'
    : remaining(s) === 0n
      ? '납부 완료'
      : s.due < date
        ? '미납 확인 필요'
        : BigInt(s.paid) > 0n
          ? '부분 납부'
          : '납부 예정'
export function monthOffset(month: string, offset: number) {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1 + offset, 1)).toISOString().slice(0, 7)
}
export function matchLines(lines: Line[], sources: Line[]) {
  const used = new Set<string>()
  return lines.map((line) => {
    const candidates = sources.filter(
      (s) => s.date === line.date && s.merchant.trim() === line.merchant.trim() && s.kind === line.kind,
    )
    const exact = candidates.filter(
      (s) => s.amount === line.amount && (!line.round || line.round === s.round),
    )
    const id = exact.length === 1 ? exact[0].tx : ''
    const key = id + '|' + line.kind + '|' + line.round
    const match =
      id && !used.has(key)
        ? '일치'
        : exact.length
          ? '중복 의심'
          : candidates.length
            ? '금액 불일치'
            : sources.some((s) => s.date === line.date && s.amount === line.amount)
              ? '매칭 후보'
              : '미연결'
    if (id) used.add(key)
    return {
      ...line,
      tx: match === '일치' ? id : '',
      originalTx: match === '일치' ? exact[0].originalTx : undefined,
      match,
    }
  })
}
export function scheduledLines(lines: Line[], plans: Workspace['installments']) {
  return lines.flatMap((line) => {
    if (line.kind !== '할부') return [line]
    const plan = plans.find((p) => p.purchase_id === line.tx)
    if (!plan || plan.needs_review || plan.principal_minor === null) return []
    const result = [
      { ...line, amount: plan.principal_minor, round: plan.payment_number + '/' + plan.payment_count },
    ]
    if (BigInt(plan.fee_minor || 0) > 0n)
      result.push({ ...line, amount: plan.fee_minor!, kind: '수수료·기타', round: result[0].round })
    return result
  })
}
