export type CardInstallmentPlan = {
  purchase_id: string
  merchant: string
  purchase_month: string
  available_minor: string
  reversed: boolean
  version: number
  first_month: string | null
  payment_count: number | null
  principal_minor: string | null
  fee_minor: string | null
  needs_review: boolean
}

export type CardInstallment = {
  purchase_id: string
  merchant: string
  account_name: string
  payment_number: number
  payment_count: number
  needs_review: boolean
  principal_minor: string | null
  fee_minor: string | null
}

/** A saved plan: `payment_count` monthly bills from `first_month` (YYYY-MM), principal and fee spread evenly. */
export type InstallmentPlan = {
  purchase_id: string; first_month: string; payment_count: number; principal_minor: string; fee_minor: string; version: number
}

const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1

/** Bill `n` (1-based) of `total` over `count` bills: the remainder goes one won at a time to the first bills. */
export function installmentShare(total: bigint, count: number, n: number) {
  return total / BigInt(count) + (BigInt(n) <= total % BigInt(count) ? 1n : 0n)
}

/** Which bill of the plan falls in `month`, or null outside the plan. */
export function paymentNumber(plan: Pick<InstallmentPlan, 'first_month' | 'payment_count'>, month: string) {
  const n = monthIndex(month) - monthIndex(plan.first_month) + 1
  return n >= 1 && n <= plan.payment_count ? n : null
}

/** Principal still to be billed after `month`. */
export function outstandingAfter(plan: InstallmentPlan, month: string) {
  let left = 0n
  for (let n = 1; n <= plan.payment_count; n++)
    if (monthIndex(plan.first_month) + n - 1 > monthIndex(month)) left += installmentShare(BigInt(plan.principal_minor), plan.payment_count, n)
  return left
}

/** This month's bill of each plan, in the shape the schedule and statements use. */
export function billsFor(plans: InstallmentPlan[], month: string) {
  return plans.flatMap((plan) => {
    const n = paymentNumber(plan, month)
    if (n === null) return []
    return [{
      purchase_id: plan.purchase_id, payment_number: n, payment_count: plan.payment_count, needs_review: false,
      principal_minor: installmentShare(BigInt(plan.principal_minor), plan.payment_count, n).toString(),
      fee_minor: installmentShare(BigInt(plan.fee_minor), plan.payment_count, n).toString(),
    }]
  })
}

export type PlanInput = { first_month: string; payment_count: string; principal_minor: string; fee_minor: string }
/** Same rules as the connected plan: from the purchase month, 2~60 bills, at least 1 won of principal per bill. */
export function validatePlan(input: PlanInput, purchaseMonth: string, available: bigint): string | null {
  const count = Number(input.payment_count)
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.first_month) || input.first_month < purchaseMonth)
    return '첫 청구 월은 구매 월 이후여야 합니다.'
  if (!Number.isInteger(count) || count < 2 || count > 60) return '할부 회차는 2~60회입니다.'
  if (!/^[1-9]\d{0,18}$/.test(input.principal_minor) || BigInt(input.principal_minor) > available || BigInt(input.principal_minor) < BigInt(count))
    return '계획 원금은 각 회차에 1원 이상 배분하고 구매 금액을 넘지 않아야 합니다.'
  if (!/^(0|[1-9]\d{0,18})$/.test(input.fee_minor)) return '예상 수수료는 0원 이상으로 입력해 주세요.'
  return null
}
