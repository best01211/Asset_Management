import type { Bucket } from '@/lib/monthly-report'
import { percent, won } from '@/lib/period-analysis'

const colors = ['#7651a4', '#36877c', '#ce8448', '#6483ad', '#ba6782', '#839054', '#95765b', '#646a91']
export const sliceColor = (i: number) => colors[i % colors.length]

export function CategoryRing({
  items,
  selected,
  pick,
}: {
  items: Bucket[]
  selected?: Bucket
  pick: (key: string) => void
}) {
  const positive = items.filter((c) => BigInt(c.amount_minor) > 0n)
  const sum = positive.reduce((n, c) => n + BigInt(c.amount_minor), 0n)
  const arcs: {start:number;size:number}[]=[]
  let accumulated=0n
  for(const c of positive){
    const start=Number(accumulated*1_000_000n/sum)/10000
    accumulated+=BigInt(c.amount_minor)
    arcs.push({start,size:Number(accumulated*1_000_000n/sum)/10000-start})
  }
  if (!sum) return <p>양수인 지출 항목이 없어 비중을 표시할 수 없습니다.</p>
  return (
    <figure className="mr-ring-figure">
      <div className="mr-ring">
        <svg viewBox="0 0 120 120" role="img" aria-label="카테고리별 지출 비중">
          {positive.map((c, i) => {
            const key = c.id || c.name
            const {start,size}=arcs[i]
            return (
              <circle
                key={key}
                cx="60"
                cy="60"
                r="47"
                pathLength="100"
                fill="none"
                stroke={sliceColor(i)}
                strokeWidth={selected === c ? 19 : 15}
                strokeDasharray={size + ' ' + (100 - size)}
                strokeDashoffset={-start}
                transform="rotate(-90 60 60)"
                onClick={() => pick(key)}
              >
                <title>
                  {c.name} · {won(c.amount_minor)} · {percent(c.amount_minor, String(sum))}
                </title>
              </circle>
            )
          })}
        </svg>
        <div>
          <small>{selected?.name}</small>
          <strong>
            {selected && BigInt(selected.amount_minor) > 0n
              ? percent(selected.amount_minor, String(sum))
              : '환불'}
          </strong>
        </div>
      </div>
      {positive.length !== items.length && (
        <figcaption>
          환불이 지출보다 큰 카테고리는 아래 목록에 별도로 표시합니다. 원형 비중은 양수 금액의 합계
          기준입니다.
        </figcaption>
      )}
    </figure>
  )
}
