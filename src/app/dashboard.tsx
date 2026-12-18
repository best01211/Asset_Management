'use client'

import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { accountBalance, postedIncomes, postedTransfers, amount, demoFinance, demoGroupBudgets, demoMonthlyPayments, demoRecurringHref, demoTargets, demoRecoveryEvents, readDemoFinance, storageKey, today } from '@/lib/local-finance'
import type { Account, Finance, Purchase } from '@/lib/local-finance'
import DemoAssetChart from './demo-asset-chart'
import { EditorialHome, RecurringPayments, ReviewPanel, homeWon } from './editorial-home'
import { BudgetSummary, CategorySpending, HomeSource } from './home-summary'
import SettingsWindow from './settings-window'
import { HomeFlow } from './home-flow'
import SidebarNav from './sidebar-nav'
import { navigation } from '@/lib/finance-navigation'
import type { NavId } from '@/lib/finance-navigation'
import './dashboard.css'
import MoneyInput from './money-input'

const currency = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 })
const won = (value: number) => currency.format(value) + '원'
const total = (purchases: Purchase[]) => purchases.reduce((sum, purchase) => sum + purchase.amount, 0)
/** Minor categories listed under their group, as the connected screens show them. */
function CategoryOptions({ data }: { data: Finance }) {
  return data.groups.map((group) => {
    const members = data.categories.filter((category) => category.groupId === group.id)
    return members.length ? <optgroup key={group.id} label={group.name}>{members.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</optgroup> : null
  })
}
type DemoPage = 'overview' | 'transactions' | 'budgets' | 'accounts'
const pageNav: Record<DemoPage, NavId> = { overview: 'home', transactions: 'transactions', budgets: 'budgets', accounts: 'accounts' }

export default function Dashboard({ page = 'overview', embedded = false, initialReviewId }: {
  page?: DemoPage; embedded?: boolean; initialReviewId?: string
}) {
  const reviewPage = page === 'transactions'
  const [finance, setFinance] = useState<Finance | null>(null)
  const [notice, setNotice] = useState('')
  const [leaving, setLeaving] = useState<string[]>([])
  const [storageWarning, setStorageWarning] = useState('')
  const [menuOpen, setMenuOpen] = useState(true)
  const [editing, setEditing] = useState<Purchase | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')

  useEffect(() => {
    try {
      const loaded = readDemoFinance(localStorage)
      // Browser storage is first available after hydration.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setFinance(loaded)
      if (initialReviewId) {
        const purchase = loaded.purchases.find((item) => item.id === initialReviewId && item.status === 'pending')
        if (purchase) setEditing(purchase)
        else setNotice('해당 거래의 검토가 이미 끝났거나 거래를 찾을 수 없습니다.')
      }
    } catch {
      setFinance(demoFinance())
      setStorageWarning('이 브라우저의 저장 데이터를 읽을 수 없습니다.')
    }
    if (page === 'overview') {
      const section = window.location.hash.slice(1)
      if (section === 'transactions' || section === 'purchase-form') {
        window.location.replace('/transactions?mode=demo&tab=review' + (section === 'purchase-form' ? '#purchase-form' : ''))
      } else if (section === 'budgets' || section === 'accounts') {
        window.location.replace('/demo/' + section)
      }
    }
  }, [page, initialReviewId])

  useEffect(() => {
    if (!finance || storageWarning) return
    try {
      localStorage.setItem(storageKey, JSON.stringify(finance))
      window.dispatchEvent(new Event('finance:demo-change'))
    } catch {
      // Surface a failure reported by the browser storage write.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setStorageWarning('브라우저에 변경 사항을 저장하지 못했습니다.')
    }
  }, [finance, storageWarning])

  if (!finance) return <main className="loading">금융 대시보드를 불러오는 중입니다.</main>
  const data = finance
  const todayDate = today()
  const month = todayDate.slice(0, 7)
  const approved = data.purchases.filter((purchase) => purchase.status === 'approved')
  const pending = data.purchases.filter((purchase) => purchase.status === 'pending')
  const approvedThisMonth = approved.filter((purchase) => purchase.date.startsWith(month))
  const balances = data.accounts.map((account) => ({
    ...account, balance: accountBalance(account, approved.filter((purchase) => purchase.date <= todayDate), finance.cardPayments?.filter(p=>p.date<=todayDate), postedIncomes(finance, todayDate), postedTransfers(finance, todayDate)),
  }))
  const { budget, spent, installment, remaining, scheduled } = demoMonthlyPayments(data, month)
  const remainingPayments = remaining.map(item => ({ ...item, href: demoRecurringHref(month, item.id) }))
  const categoryTotals = new Map<string, number>()
  for (const purchase of approvedThisMonth) {
    categoryTotals.set(purchase.categoryId, (categoryTotals.get(purchase.categoryId) ?? 0) + purchase.amount)
  }
  // Group budgets count each installment in its spending month; the spending card keeps the ledger.
  const groupBudgets = demoGroupBudgets(data, month)
  const targets = data.targets ?? demoTargets()
  const categorySpending = data.categories.filter((item) => categoryTotals.has(item.id)).map((item) => ({
    id: item.id, name: item.name, amount: BigInt(categoryTotals.get(item.id) ?? 0),
    href: '/transactions?' + new URLSearchParams({ mode: 'demo', category: item.id, month }),
  }))
  const recentPending = [...pending].sort((left, right) => right.date.localeCompare(left.date)).slice(0, 3)
  const recoveryCount = (data.recoveryEvents ?? demoRecoveryEvents()).filter((event) => event.status === 'parse_failed').length
  const visible = pending
    .filter((purchase) => (!category || purchase.categoryId === category)
      && purchase.merchant.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((left, right) => right.date.localeCompare(left.date))

  function savePurchase(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const values = new FormData(form)
    const merchant = String(values.get('merchant') ?? '').trim()
    const date = String(values.get('date') ?? '')
    const paid = amount(values.get('amount'), 1)
    const accountId = String(values.get('accountId') ?? '')
    const categoryId = String(values.get('categoryId') ?? '')
    const targetId = String(values.get('targetId') ?? '')
    if (!merchant || merchant.length > 80 || !/^\d{4}-\d{2}-\d{2}$/.test(date) || paid === null
      || !data.accounts.some((account) => account.id === accountId)
      || !data.categories.some((category) => category.id === categoryId)
      || (targetId && !targets.some((target) => target.id === targetId))) {
      setNotice('거래 정보를 확인해 주세요.')
      return
    }
    const purchase: Purchase = {
      id: editing?.id ?? crypto.randomUUID(), merchant, date, amount: paid, accountId, categoryId, status: 'pending',
      ...(targetId && !targets.find((target) => target.id === targetId)?.isDefault ? { targetId } : {}),
    }
    setFinance((current) => current && ({
      ...current,
      purchases: editing
        ? current.purchases.map((item) => item.id === editing.id && item.status === 'pending' ? purchase : item)
        : [purchase, ...current.purchases],
    }))
    if (!editing) form.reset()
    setEditing(null)
    setNotice(editing ? '대기 거래를 수정했습니다.' : '거래를 검토 대기에 추가했습니다.')
  }

  // Confirmed rows leave the pending list, so they slide out first and only then change status.
  function approve(ids: string[]) {
    const valid = new Set(pending.filter((purchase) => ids.includes(purchase.id) && !leaving.includes(purchase.id)).map((purchase) => purchase.id))
    if (!valid.size) return
    setLeaving((current) => [...current, ...valid])
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    setTimeout(() => confirmPurchases(valid), reduce ? 0 : 220)
  }

  function confirmPurchases(valid: Set<string>) {
    setLeaving((current) => current.filter((id) => !valid.has(id)))
    setFinance((current) => current && ({
      ...current,
      purchases: current.purchases.map((purchase) => purchase.status === 'pending' && valid.has(purchase.id)
        ? { ...purchase, status: 'approved' } : purchase),
    }))
    setSelected((current) => current.filter((id) => !valid.has(id)))
    setEditing((current) => current && valid.has(current.id) ? null : current)
    setNotice(`${valid.size}건을 확정했습니다.`)
  }

  function saveAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const values = new FormData(form)
    const name = String(values.get('name') ?? '').trim()
    const kind = values.get('kind')
    const opening = amount(values.get('opening'))
    if (!name || opening === null || (kind !== 'asset' && kind !== 'credit')) {
      setNotice('계좌 이름과 초기 잔액을 확인해 주세요.')
      return
    }
    const account: Account = { id: crypto.randomUUID(), name, kind, opening, openedOn: todayDate }
    setFinance((current) => current && ({ ...current, accounts: [...current.accounts, account] }))
    form.reset()
    setNotice('계좌를 추가했습니다.')
  }

  function saveGroupBudget(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const values = new FormData(form)
    const groupId = String(values.get('groupId') ?? '')
    const raw = String(values.get('budget') ?? '').trim()
    const limit = raw ? amount(raw) : null
    if (!data.groups.some((group) => group.id === groupId) || (raw && limit === null)) {
      setNotice('대분류와 예산을 확인해 주세요.')
      return
    }
    setFinance((current) => current && ({
      ...current,
      groups: current.groups.map((group) => group.id === groupId ? { ...group, budget: limit } : group),
    }))
    form.reset()
    setNotice(limit === null ? '대분류 예산을 지웠습니다.' : '대분류 월 예산을 저장했습니다.')
  }

  const content = <>
    {page === 'overview' && <section id="overview" aria-labelledby="overview-title">
      <div className="section-heading demo-heading">
        <h1 id="overview-title">금융 현황</h1>
        <div className="home-heading-meta"><time className="demo-current-month" dateTime={month}>{month.slice(0, 4)}년 {Number(month.slice(5))}월</time>
          <HomeSource source="샘플 데이터" detail={storageWarning ? '브라우저 저장 상태 확인 필요' : '이 브라우저에 저장'} />
          <SettingsWindow demo />
        </div>
      </div>
      <EditorialHome
        budget={<BudgetSummary budget={budget} spent={spent} installment={installment} scheduled={scheduled} href="/demo/budgets" />}
        flow={<HomeFlow demo date={todayDate} />}
        assets={<DemoAssetChart data={data} approved={approved} date={todayDate} />}
        review={<ReviewPanel href="/transactions?mode=demo&tab=review" count={pending.length} amount={BigInt(total(pending))}>
          {recoveryCount > 0 && <a className="home-review-status" href="/notification-recovery">알림 복구 필요 {recoveryCount}건</a>}
          {recentPending.length > 0 && <ul className="home-review-list">{recentPending.map((purchase) => <li key={purchase.id}>
            <div><strong>{purchase.merchant}</strong><small>{purchase.date} · {data.categories.find((item) => item.id === purchase.categoryId)?.name ?? '미분류'}</small></div>
            <b>{homeWon(purchase.amount)}</b>
          </li>)}</ul>}
        </ReviewPanel>}
        recurring={<RecurringPayments payments={remainingPayments} date={todayDate} href={demoRecurringHref(month)} />}
        categories={<CategorySpending entries={categorySpending} total={approvedThisMonth.reduce((sum, purchase) => sum + BigInt(purchase.amount), 0n)} />}
      />
    </section>}
    <div className="feedback" role="status"><span key={storageWarning || notice} className="notice-text">{storageWarning || notice}</span></div>
    {reviewPage && <section id="transactions" className="panel" aria-labelledby="transactions-title">
      <div className="section-heading demo-heading"><h2 id="transactions-title">거래 목록</h2><div className="row-actions">
        <a className="button outline" href="/transactions?tab=review&mode=connected">연결된 거래 검토</a>
        <a className="button outline" href="/notification-recovery">알림 복구</a>
        <a className="button outline" href="#purchase-form">거래 입력</a>
      </div></div>
      <div className="toolbar">
        <label>가맹점 검색<input type="search" value={query} onChange={(event) => { setQuery(event.target.value); setSelected([]) }} placeholder="가맹점 이름" /></label>
        <label>카테고리<select value={category} onChange={(event) => { setCategory(event.target.value); setSelected([]) }}>
          <option value="">전체</option><CategoryOptions data={data} />
        </select></label>
        <button type="button" disabled={!selected.length} onClick={() => approve(selected)}>선택 승인 ({selected.length})</button>
      </div>
      <div className="table-scroll">
        <table>
          <thead><tr><th scope="col">선택</th><th scope="col">가맹점</th><th scope="col">거래일</th><th scope="col">계좌</th><th scope="col">카테고리</th><th scope="col" className="numeric">금액</th><th scope="col">상태</th><th scope="col">작업</th></tr></thead>
          <tbody>
            {visible.map((purchase) => <tr key={purchase.id} data-leaving={leaving.includes(purchase.id) || undefined}>
              <td>{purchase.status === 'pending' && <input type="checkbox" aria-label={`${purchase.merchant} 선택`} checked={selected.includes(purchase.id)} onChange={(event) => {
                const checked = event.target.checked
                setSelected((current) => checked ? [...current, purchase.id] : current.filter((id) => id !== purchase.id))
              }} />}</td>
              <th scope="row">{purchase.merchant}</th><td>{purchase.date}</td>
              <td>{data.accounts.find((account) => account.id === purchase.accountId)?.name}</td>
              <td>{data.categories.find((category) => category.id === purchase.categoryId)?.name}</td>
              <td className="numeric">{won(purchase.amount)}</td>
              <td><span className={`badge ${purchase.status}`}>{purchase.status === 'pending' ? '대기' : '확정'}</span></td>
              <td>{purchase.status === 'pending' && <div className="row-actions"><a href="#purchase-form" onClick={() => setEditing(purchase)}>수정</a><button type="button" className="outline" onClick={() => approve([purchase.id])}>승인</button></div>}</td>
            </tr>)}
            {!visible.length && <tr><td colSpan={8}>조건에 맞는 거래가 없습니다.</td></tr>}
          </tbody>
        </table>
      </div>
      <form id="purchase-form" key={editing?.id ?? 'new'} onSubmit={savePurchase}>
        <h3>{editing ? '대기 거래 수정' : '새 구매 거래'}</h3>
        <div className="fields">
          <label>가맹점<input name="merchant" required maxLength={80} defaultValue={editing?.merchant} /></label>
          <label>거래일<input name="date" type="date" required defaultValue={editing?.date ?? today()} /></label>
          <label>금액 (원)<MoneyInput name="amount" min="1" max="100000000000" required defaultValue={editing?.amount} /></label>
          <label>계좌<select name="accountId" required defaultValue={editing?.accountId}>{data.accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
          <label>카테고리<select name="categoryId" required defaultValue={editing?.categoryId}><CategoryOptions data={data} /></select></label>
          <label>대상<select name="targetId" defaultValue={editing?.targetId ?? targets.find((target) => target.isDefault)?.id}>{targets.map((target) => <option key={target.id} value={target.id}>{target.name}</option>)}</select></label>
        </div>
        <div className="row-actions"><button type="submit">{editing ? '수정 저장' : '대기에 추가'}</button>{editing && <button type="button" className="outline" onClick={() => setEditing(null)}>취소</button>}</div>
      </form>
    </section>}
    {page === 'accounts' && <section id="accounts" className="panel" aria-labelledby="accounts-title">
        <div className="section-heading demo-heading"><h1 id="accounts-title">계좌·카드 설정</h1></div>
        <ul className="summary-list">{balances.map((account) => <li key={account.id}><div><strong>{account.name}</strong><small>{account.kind === 'asset' ? '자산' : '카드 부채'} · 초기 {won(account.opening)}</small></div><strong>{won(account.balance)}</strong></li>)}</ul>
        <form onSubmit={saveAccount}>
          <h3>계좌 추가</h3>
          <div className="fields"><label>이름<input name="name" required maxLength={60} /></label><label>계좌 유형<select name="kind"><option value="asset">자산</option><option value="credit">신용카드 부채</option></select></label><label>초기 잔액 (원)<input type="number" name="opening" min="0" max="100000000000" required /></label></div>
          <button type="submit">계좌 추가</button>
        </form>
      </section>}
    {page === 'budgets' && <section id="budgets" className="panel" aria-labelledby="budgets-title">
        <div className="section-heading demo-heading"><h1 id="budgets-title">대분류 예산 설정</h1></div>
        <ul className="summary-list">{groupBudgets.filter((group) => group.budget != null || group.spent > 0n).map((group) => {
          const used = Number(group.spent), limit = group.budget
          return <li key={group.id} className="budget-item"><div><strong>{group.name}</strong><small>{won(used)} / {limit == null ? '예산 없음' : won(limit)}</small></div>
            {limit != null && <progress aria-label={`${group.name} 예산 사용량`} value={Math.min(used, limit)} max={limit || 1} />}
            <small>{limit == null ? '예산을 정하지 않았어요' : used > limit ? `초과 ${won(used - limit)}` : `남은 예산 ${won(limit - used)}`}</small></li>
        })}</ul>
        <form onSubmit={saveGroupBudget}>
          <h3>대분류 월 예산</h3>
          <p>예산은 대분류마다 정해요. 비우고 저장하면 그 대분류의 예산을 지워요.</p>
          <div className="fields"><label>대분류<select name="groupId" required>{data.groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label><label>월 예산 (원)<MoneyInput name="budget" min="0" max="100000000000" /></label></div>
          <button type="submit">예산 저장</button>
        </form>
      </section>}
  </>
  if (embedded) return content

  return (
    <div className={`shell demo-dashboard${menuOpen ? '' : ' compact'}${page === 'overview' ? ' editorial-home' : ''}`}>
      <aside className="sidebar">
        <div className="home-brand-row">
          <a className="brand" href={page === 'overview' ? '#overview' : '/demo'} aria-label="자산 관리"><span className="brand-art" aria-hidden="true" /> <strong>자산 관리</strong></a>
          <button className="sidebar-toggle" type="button" aria-controls="demo-main-menu" aria-expanded={menuOpen} aria-label={menuOpen ? '메뉴 접기' : '메뉴 펼치기'} title={menuOpen ? '메뉴 접기' : '메뉴 펼치기'} onClick={() => setMenuOpen(!menuOpen)}>
            <span aria-hidden="true">{menuOpen ? '‹' : '›'}</span>
          </button>
        </div>
        {menuOpen ? <SidebarNav demo id="demo-main-menu" current={pageNav[page]} hrefFor={(id, href) => id === 'home' && page === 'overview' ? '#overview' : href} />
        : <nav id="demo-main-menu" aria-label="메인 메뉴">
          {navigation(true).map((item) => <a key={item.id} href={item.id === 'home' && page === 'overview' ? '#overview' : item.href}
            aria-label={item.label} title={item.label} aria-current={pageNav[page] === item.id ? 'page' : undefined}>
            <span aria-hidden="true">{item.mark}</span><span className="nav-label">{item.label}</span>
          </a>)}
        </nav>}
      </aside>
      <main>
        {page !== 'overview' && <header className="topbar"><HomeSource source="샘플 데이터" detail="이 브라우저에 저장" /></header>}
        <div className="content">{content}</div>
      </main>
    </div>
  )
}
