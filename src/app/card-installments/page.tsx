import type { Metadata } from 'next'
import Link from 'next/link'
import type { CardInstallment, CardInstallmentPlan } from '@/lib/card-installments'
import { formatWon } from '@/lib/format-finance'
import { isBudgetMonth } from '@/lib/monthly-budget'
import { isUuid } from '@/lib/supabase/pending-expenses'
import { createClient } from '@/lib/supabase/server'
import FinanceSidebar from '../finance-sidebar'
import DemoInstallments from './demo-installments'
import PlanEditor from './plan-editor'
import '../dashboard.css'
import '../investments/investments.css'
import '../card-statements/statements.css'
import './installments.css'

export const metadata: Metadata = { title: '카드 할부 청구 계획 | 개인 금융 관리' }
export const dynamic = 'force-dynamic'

async function readPlans(month: string, purchaseId: unknown) {
  const supabase = await createClient()
  if (!supabase) return { error: 'Supabase 연결이 설정되지 않았습니다.' }
  const { data: { user }, error } = await supabase.auth.getUser()
  if (error || !user) return { error: '인증된 사용자 세션이 필요합니다.' }
  const [schedule, purchase] = await Promise.all([
    supabase.rpc('list_card_installments', { p_month: month + '-01' }),
    isUuid(purchaseId) ? supabase.rpc('get_card_installment_plan', { p_purchase_id: purchaseId }) : null,
  ])
  return {
    schedule: schedule.error ? null : schedule.data as CardInstallment[],
    plan: purchase?.data as CardInstallmentPlan | null,
    planError: purchaseId !== undefined && !purchase?.data,
  }
}

// Same frame as 「카드 명세서·납부」: a header with the payment month, a summary bar, then the list and the plan form.
// The month is the payment month (납부월): a purchase made in December is first paid in January.
function Frame({ demo, month, purchaseId, children }: { demo: boolean; month: string; purchaseId?: string; children: React.ReactNode }) {
  return <div className="shell demo-dashboard iv-shell">
    <FinanceSidebar demo={demo} current="installments" />
    <main className="content">
      <div className="iv-page cs-page ci-page">
        <header className="iv-header">
          <div>
            <small>{demo ? '브라우저 샘플' : '카드 정산'} · {month} 납부월</small>
            <h1>카드 할부 청구 계획</h1>
          </div>
          <form className="iv-tools" method="get">
            {demo && <input type="hidden" name="mode" value="demo" />}
            {purchaseId && <input type="hidden" name="purchase_id" value={purchaseId} />}
            <label>납부월 <input name="month" type="month" min="1900-01" max="9998-12" defaultValue={month} required /></label>
            <button type="submit">조회</button>
            <Link className="button outline" href={'/card-statements?' + new URLSearchParams(demo ? { mode: 'demo', month } : { month })}>카드 명세서·납부</Link>
          </form>
        </header>
        {children}
      </div>
    </main>
  </div>
}

export default async function CardInstallmentsPage({ searchParams }: {
  searchParams: Promise<{ month?: string | string[]; purchase_id?: string | string[]; mode?: string | string[] }>
}) {
  const params = await searchParams
  const currentMonth = new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', timeZone: 'Asia/Seoul' }).format(new Date())
  const month = isBudgetMonth(params.month) ? params.month : currentMonth
  if (params.mode === 'demo' || (params.mode !== 'connected' && !(await createClient()))) {
    const purchaseId = typeof params.purchase_id === 'string' ? params.purchase_id : undefined
    return <Frame demo month={month} purchaseId={purchaseId}>
      <DemoInstallments key={month} month={month} purchaseId={purchaseId ?? null} />
    </Frame>
  }
  const { error, schedule, plan, planError } = await readPlans(month, params.purchase_id)
  const principal = schedule?.reduce((sum, item) => sum + BigInt(item.principal_minor ?? '0'), 0n) ?? 0n
  const fee = schedule?.reduce((sum, item) => sum + BigInt(item.fee_minor ?? '0'), 0n) ?? 0n
  const last = schedule?.filter((item) => item.payment_number === item.payment_count).length ?? 0

  return <Frame demo={false} month={month} purchaseId={isUuid(params.purchase_id) ? params.purchase_id : undefined}>
    {error ? <section className="iv-panel"><p role="status">{error}</p></section> : <>
      <section className="iv-summary" aria-label={month + ' 할부 요약'}>
        <div><span>{month} 할부 납부 예정</span><strong>{schedule ? formatWon(String(principal + fee)) : '—'}</strong></div>
        <div><span>할부 건수</span><b>{schedule ? schedule.length + '건' : '—'}</b></div>
        <div><span>예상 수수료</span><b>{schedule ? formatWon(String(fee)) : '—'}</b></div>
        <div><span>이번 달에 끝나는 할부</span><b>{schedule ? last + '건' : '—'}</b></div>
      </section>
      <div className="cs-grid">
        <section className="iv-panel" aria-labelledby="installment-schedule">
          <div className="iv-header">
            <h2 id="installment-schedule">{month} 납부할 할부</h2>
            <small>계획 원금과 예상 수수료 기준</small>
          </div>
          {!schedule ? <p role="status">청구 계획을 불러오지 못했습니다.</p>
            : schedule.length === 0 ? <p className="ci-empty">이 달에 납부할 할부가 없습니다.</p>
            : <div className="cs-scroll"><table>
              <thead><tr><th>구매</th><th>카드</th><th>회차</th><th className="ci-num">원금</th><th className="ci-num">수수료</th></tr></thead>
              <tbody>{schedule.map((item) => <tr key={item.purchase_id} aria-current={item.purchase_id === params.purchase_id || undefined}>
                <td><Link href={'/card-installments?' + new URLSearchParams({ month, purchase_id: item.purchase_id })}>{item.merchant}</Link></td>
                <td>{item.account_name}</td>
                <td>{item.payment_number}/{item.payment_count}회</td>
                {item.needs_review ? <td className="ci-num" colSpan={2}>환불 후 재확인 필요</td> : <>
                  <td className="ci-num">{formatWon(item.principal_minor ?? '0')}</td>
                  <td className="ci-num">{item.fee_minor && item.fee_minor !== '0' ? formatWon(item.fee_minor) : '—'}</td>
                </>}
              </tr>)}</tbody>
            </table></div>}
        </section>
        {plan ? <PlanEditor key={plan.purchase_id} initialPlan={plan} /> : <aside className="iv-panel" aria-labelledby="installment-pick">
          <h2 id="installment-pick">할부 계획 등록</h2>
          <p>{planError ? '할부 계획을 연결할 신용카드 구매를 찾지 못했습니다.' : '목록에서 구매를 고르면 회차와 수수료를 고칠 수 있습니다. 새 할부는 확정된 신용카드 구매에서 등록합니다.'}</p>
          <Link className="button outline" href="/transactions">거래 내역 열기</Link>
        </aside>}
      </div>
    </>}
  </Frame>
}
