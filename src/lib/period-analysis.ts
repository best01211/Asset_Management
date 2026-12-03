import { dayOf, replay, holdings, scale, type Book } from './investment-book'
import { today } from './local-finance'
import { reportRows, type Snapshot, type Balance, type Bucket, type DataRow } from './monthly-report'

export const shiftMonth = (m: string, n: number) =>
  new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n)).toISOString().slice(0, 7)
export const diff = (a?: string | null, b?: string | null) =>
  a == null || b == null ? null : String(BigInt(a) - BigInt(b))
export const won = (n?: string | null) => (n == null ? '자료 부족' : BigInt(n).toLocaleString('ko-KR') + '원')
const sum = (s: string[]) => String(s.reduce((a, b) => a + BigInt(b), 0n))
export const percent = (n: string | null, d: string | null) =>
  n === null || d === null || !BigInt(d)
    ? '—'
    : String(Number((BigInt(n) * 1000n) / (BigInt(d) < 0n ? -BigInt(d) : BigInt(d))) / 10) + '%'
function buckets(all: Bucket[]) {
  const map = new Map<string, Bucket>()
  for (const c of all) {
    const k = c.id || c.name,
      old = map.get(k)
    map.set(k, {
      ...c,
      amount_minor: sum([old?.amount_minor || '0', c.amount_minor]),
      count: c.count == null ? undefined : (old?.count || 0) + c.count,
    })
  }
  return [...map.values()]
}
type MonthPart = { month: string; version: number; snapshot: Snapshot }
export function annualSnapshot(months: MonthPart[]): Snapshot {
  const parts = months.map((m) => m.snapshot),
    first = parts[0],
    last = parts.at(-1)!
  const total = (key: 'spending_minor' | 'gross_spending_minor' | 'fee_minor' | 'refund_minor') =>
    sum(parts.map((s) => s.ledger[key]))
  return {
    ...last,
    months,
    movements: parts.flatMap((p) => p.movements || []),
    opening: first.opening,
    openingInvestment: first.investment,
    income: parts.every((s) => s.income) ? buckets(parts.flatMap((s) => s.income!)) : undefined,
    ledger: {
      spending_minor: total('spending_minor'),
      gross_spending_minor: total('gross_spending_minor'),
      refund_minor: total('refund_minor'),
      fee_minor: total('fee_minor'),
      categories: buckets(
        parts.flatMap((s) =>
          s.ledger.categories.map((c) => ({ ...c, count: c.count ?? s.category_counts?.[c.id || c.name] })),
        ),
      ),
    },
    budget: {
      total: {
        amount_minor: parts.every((s) => s.budget.total?.amount_minor != null)
          ? sum(parts.map((s) => s.budget.total!.amount_minor!))
          : null,
      },
      categories: [],
    },
    statements: parts.flatMap((s) => s.statements || []),
  }
}
type RawClosing<T> = {
  month: string
  latest_version: number
  current: T
  saved: { version: number; created_at: string; snapshot: T } | null
  changed: boolean | null
}
export function normalizeClosing(data: RawClosing<Snapshot | MonthPart[]>): RawClosing<Snapshot> {
  const normalize = (s: Snapshot | MonthPart[]) => (Array.isArray(s) ? annualSnapshot(s) : s)
  return {
    ...data,
    current: normalize(data.current),
    saved: data.saved ? { ...data.saved, snapshot: normalize(data.saved.snapshot) } : null,
  }
}
const minor = (n: bigint) => String((n + ((n < 0n ? -1n : 1n) * scale) / 2n) / scale)
function investments(book: Book | undefined, date: string) {
  if (!book) return null
  const events = book.events.filter((e) => dayOf(e.at) <= date),
    quotes = book.quotes.filter(
      (q) => dayOf(q.at) <= date && Date.parse(date) - Date.parse(dayOf(q.at)) <= 7 * 86400000,
    )
  const ledger = replay({ ...book, events }),
    rows = holdings([...ledger.stocks, ...ledger.cash], quotes)
  const balances: Balance[] = rows.map((h) => ({
    id: 'inv:' + h.id,
    name: h.name || h.symbol || h.currency,
    kind: 'asset',
    balance_minor: h.value === null ? null : minor(h.value),
  }))
  if (ledger.wonCash)
    balances.push({
      id: 'inv:KRW',
      name: '증권 계좌 원화',
      kind: 'asset',
      balance_minor: minor(ledger.wonCash),
    })
  return {
    balances,
    ledger,
    unrealized: rows.every((h) => h.gain !== null) ? rows.reduce((n, h) => n + h.gain!, 0n) : null,
  }
}
export function analyze(period: string, s: Snapshot) {
  const start = (period.length === 4 ? period + '-01' : period) + '-01',
    next = period.length === 4 ? Number(period) + 1 + '-01' : shiftMonth(period, 1)
  const prior = new Date(Date.parse(start) - 86400000).toISOString().slice(0, 10),
    end = new Date(Date.parse(next + '-01') - 86400000).toISOString().slice(0, 10)
  const left = investments(s.openingInvestment || s.investment, prior),
    right = investments(s.investment, end > today() ? today() : end)
  const opening = [...(s.opening || []), ...(left?.balances || [])],
    closing = [...s.accounts, ...(right?.balances || [])]
  const net = (rows: Balance[]) =>
    rows.length && rows.every((a) => a.balance_minor !== null)
      ? sum(rows.map((a) => String(BigInt(a.balance_minor!) * (a.kind === 'asset' ? 1n : -1n))))
      : null
  const before = s.opening ? net(opening) : null,
    after = net(closing)
  const incomeBuckets = s.income ? [...s.income] : undefined
  if (incomeBuckets && left && right) {
    const dividend = minor(right.ledger.dividends - left.ledger.dividends)
    const count = s.investment!.events.filter(
      (e) => e.kind === 'dividend' && !e.cancelled && dayOf(e.at) >= start && dayOf(e.at) <= end,
    ).length
    if (count)
      incomeBuckets.push({ id: 'investment-dividend', name: '증권 배당', amount_minor: dividend, count })
  }
  const income = incomeBuckets ? sum(incomeBuckets.map((c) => c.amount_minor)) : null,
    expense = s.ledger.spending_minor
  const balanceKey = (a: Balance) => a.id || a.kind + ':' + a.name
  const assets = [...new Map([...opening, ...closing].map((a) => [balanceKey(a), a])).values()].map((a) => {
    const k = balanceKey(a),
      first = opening.find((b) => balanceKey(b) === k),
      last = closing.find((b) => balanceKey(b) === k)
    const lo = first ? first.balance_minor : k.startsWith('inv:') && left ? '0' : null,
      hi = last ? last.balance_minor : k.startsWith('inv:') && right ? '0' : null
    return { key: k, name: a.name, kind: a.kind, lo, hi, change: diff(hi, lo) }
  })
  const performance =
    left && right
      ? {
          '평가손익 변화':
            left.unrealized === null || right.unrealized === null
              ? null
              : minor(right.unrealized - left.unrealized),
          실현손익: minor(right.ledger.realized - left.ledger.realized),
          배당: minor(right.ledger.dividends - left.ledger.dividends),
          '실현 환차손익':
            right.ledger.fxGain === null || left.ledger.fxGain === null
              ? null
              : minor(right.ledger.fxGain - left.ledger.fxGain),
          '수수료·세금': minor(right.ledger.charges - left.ledger.charges),
        }
      : null
  return {
    income,
    incomeBuckets,
    expense,
    surplus: diff(income, expense),
    after,
    change: assets.some((a) => a.change === null) ? null : diff(after, before),
    budget: diff(s.budget.total?.amount_minor, expense),
    assets,
    performance,
    start,
    end,
  }
}
export function closingInsights(snapshot: Snapshot, a: ReturnType<typeof analyze>, previous?: Snapshot) {
  const top = snapshot.ledger.categories.reduce<(typeof snapshot.ledger.categories)[number] | undefined>(
    (best, item) => BigInt(item.amount_minor) > BigInt(best?.amount_minor ?? '0') ? item : best, undefined)
  const hasPrior = previous && (previous.accounts.some(c => c.balance_minor !== null) ||
    previous.ledger.categories.some(c => BigInt(c.amount_minor) !== 0n))
  let spending = '전체 소비는 ' + won(a.expense) + '입니다. 직전 기간과의 비교 자료가 부족합니다.'
  if (hasPrior) {
    const delta = BigInt(a.expense) - BigInt(previous.ledger.spending_minor)
    spending = delta === 0n ? '전체 소비는 직전 기간과 같은 ' + won(a.expense) + '입니다.'
      : '전체 소비는 직전 기간 ' + won(previous.ledger.spending_minor) + '에서 ' + won(a.expense) +
        '으로 ' + won(String(delta < 0n ? -delta : delta)) + (delta > 0n ? ' 늘었습니다.' : ' 줄었습니다.')
  }
  const overBudget = a.budget !== null && BigInt(a.budget) < 0n
  return {
    spending: {
      category: top?.id || top?.name || '',
      title: top ? top.name + '에 가장 많이 썼습니다' : '확정 지출 집계',
      text: (top ? top.name + ' 지출은 ' + won(top.amount_minor) + '입니다. ' : '양수인 카테고리 지출이 없습니다. ') + spending,
    },
    budget: {
      title: a.budget === null ? '예산 기준 미설정' : overBudget ? '소비가 예산을 초과했습니다' : '예산 잔여액',
      text: a.budget === null ? '확정 소비는 ' + won(a.expense) + '입니다. 전체 예산 자료가 부족해 사용률을 계산할 수 없습니다.'
        : '전체 예산 ' + won(snapshot.budget.total?.amount_minor) + ' 중 ' + won(a.expense) + '을 사용했습니다. ' +
          (overBudget ? '초과 금액은 ' + won(a.budget.slice(1)) : '남은 예산은 ' + won(a.budget)) + '입니다.',
    },
    assets: {
      title: a.change === null ? '평가 자료 검토 필요' : '기간 순자산 변화',
      text: a.change === null ? '순자산 변화를 계산하려면 기초와 기말의 자산·부채 평가액이 모두 필요합니다. 자산 상세에서 잔액과 투자 시세를 확인하세요.'
        : '기초 순자산 ' + won(diff(a.after, a.change)) + '에서 기말 ' + won(a.after) + '으로 바뀌었습니다.' +
          (a.surplus === null ? '' : ' 같은 기간 수입에서 소비를 뺀 금액은 ' + won(a.surplus) + '입니다.'),
    },
  }
}

export const sections = [
  '핵심 금융 요약',
  '수입·지출 분석',
  '소비 카테고리 분석',
  '예산 성과',
  '자산·부채 비교',
  '투자·외화 성과',
  '기간 비교',
  'AI 결산 인사이트',
] as const
export const templates = ['종합 금융 결산', '소비·예산 결산', '자산·투자 결산']
export const defaults = (i: number) =>
  i === 1 ? [0, 1, 2, 3, 7] : i === 2 ? [0, 4, 5, 6] : sections.map((_, i) => i)
export function documentRows(
  p: string,
  s: Snapshot,
  v: number | null,
  chosen: number[],
  previous?: Snapshot,
): DataRow[] {
  const a = analyze(p, s),
    base = reportRows(s, v),
    rows: DataRow[] = [['결산', '대상 기간', p], base[0]]
  function put(i: number, label: string, val: string | null) {
    if (chosen.includes(i)) rows.push([sections[i], label, val ?? '자료 부족'])
  }
  put(0, '수입 − 소비', a.surplus)
  put(0, '순자산 변화', a.change)
  put(1, '총수입', a.income)
  put(1, '소비 지출', a.expense)
  for (const b of base.slice(1)) {
    const i =
      b[0] === '지출' || b[0] === '카드 명세서'
        ? 1
        : b[0] === '카테고리 지출'
          ? 2
          : b[0].includes('예산')
            ? 3
            : 4
    if (chosen.includes(i)) rows.push(b)
  }
  for (const b of a.incomeBuckets || []) put(1, b.name, b.amount_minor)
  for (const b of a.assets) {
    put(4, b.name + ' 기초', b.lo)
    put(4, b.name + ' 기말', b.hi)
    put(4, b.name + ' 증감', b.change)
  }
  for (const [label, val] of Object.entries(a.performance || {})) put(5, label, val)
  if (!a.performance) put(5, '투자 성과', null)
  put(6, '직전 기간 대비 소비 증감', diff(a.expense, previous?.ledger.spending_minor))
  if (chosen.includes(7)) {
    for (const insight of Object.values(closingInsights(s, a, previous))) put(7, insight.title, insight.text)
  }
  return rows
}
