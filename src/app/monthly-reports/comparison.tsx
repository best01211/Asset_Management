import { useState, useEffect } from 'react'
import { analyze, shiftMonth, won, diff, percent } from '@/lib/period-analysis'
import { today } from '@/lib/local-finance'
import { closingBasis, type Snapshot } from '@/lib/monthly-report'
import { read } from './data'
export function PeriodComparison({
  period,
  demo,
  snapshot,
  version,
}: {
  period: string
  demo: boolean
  snapshot: Snapshot
  version: number | null
}) {
  const annual = period.length === 4,
    [mode, choose] = useState(annual ? '전년' : '전월'),
    prior = annual ? String(Number(period) - 1) : shiftMonth(period, -1)
  const [custom, setCustom] = useState(prior),
    [trend, expand] = useState(false),
    [error, fail] = useState('')
  const target = mode === '사용자 지정' ? custom : mode === '전년 동월' ? shiftMonth(period, -12) : prior
  const valid =
    (annual ? /^\d{4}$/ : /^\d{4}-(0[1-9]|1[0-2])$/).test(target) &&
    target >= '1900' &&
    target !== period &&
    target <= today().slice(0, period.length)
  const [other, loaded] = useState<{ key: string; s: Snapshot }>(),
    [series, plot] = useState<{ p: string; v: string }[]>([])
  useEffect(() => {
    let live = true
    if (valid)
      read(demo, target, null)
        .then((r) => {
          if (live) {
            loaded({ key: target, s: r.current })
            fail('')
          }
        })
        .catch(() => {
          if (live) fail('비교 자료를 읽지 못했습니다.')
        })
    return () => {
      live = false
    }
  }, [demo, target, valid])
  useEffect(() => {
    let live = true
    if (trend) {
      const periods = Array.from({ length: annual ? 3 : 6 }, (_, i) =>
        annual ? String(Number(period) - 2 + i) : shiftMonth(period, i - 5),
      ).filter((p) => p >= '1900')
      Promise.all(
        periods.map(async (p) => {
          const s = p === period ? snapshot : (await read(demo, p, null)).current
          return s.ledger.categories.some((c) => BigInt(c.amount_minor) !== 0n) ||
            s.accounts.some((a) => a.balance_minor !== null)
            ? { p, v: s.ledger.spending_minor }
            : null
        }),
      )
        .then((rows) => {
          if (live) plot(rows.filter((x) => x !== null))
        })
        .catch(() => {
          if (live) fail('추세 자료를 읽지 못했습니다.')
        })
    }
    return () => {
      live = false
    }
  }, [trend, annual, period, demo, snapshot])
  const a = analyze(period, snapshot),
    b = valid && other?.key === target ? analyze(target, other.s) : null
  const fields = {
    income: '총수입',
    expense: '소비 지출',
    surplus: '수입 − 소비',
    after: '기말 순자산',
    change: '순자산 증감',
  } as const
  const flows = ['income', 'expense', 'surplus'] as const
  const magnitudes = flows
    .flatMap((k) => [a[k], b?.[k]])
    .filter((v) => v != null)
    .map((v) => BigInt(v!))
  const magnitude = magnitudes.reduce((max, n) => {
    const abs = n < 0n ? -n : n
    return abs > max ? abs : max
  }, 1n)
  const signed = magnitudes.some((n) => n < 0n)
  const peak = Math.max(1, ...series.map((x) => Math.abs(Number(x.v))))
  return (
    <section className="iv-panel">
      <header className="iv-header">
        <h2>기간 비교</h2>
        <div className="iv-tools">
          <select aria-label="비교 방식" value={mode} onChange={(e) => choose(e.target.value)}>
            {(annual ? ['전년', '사용자 지정'] : ['전월', '전년 동월', '사용자 지정']).map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
          {mode === '사용자 지정' && (
            <input
              aria-label="비교 기간"
              type={annual ? 'number' : 'month'}
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
            />
          )}
        </div>
      </header>
      <p>
        {period} · {closingBasis(version)} / {target} · 최신 거래 기준{' '}
        {(period === today().slice(0, period.length) || target === today().slice(0, period.length)) &&
          ' · 진행 중인 기간 포함'}
      </p>
      {error && <p role="alert">{error}</p>}
      {!valid ? (
        <p>기준 기간과 다른 유효한 과거 또는 현재 기간을 선택하세요.</p>
      ) : b ? (
        <>
          <figure className="mr-compare">
            <figcaption>수입·소비 비교</figcaption>
            <div className="mr-compare-key">
              <span>{target}</span>
              <span>{period}</span>
            </div>
            {flows.map((k) => (
              <div key={k} className="mr-compare-group">
                <b>{fields[k]}</b>
                {[b[k], a[k]].map((value, i) => {
                  const n = BigInt(value || 0),
                    size = (Number(((n < 0n ? -n : n) * 10000n) / magnitude) / 100) * (signed ? 0.5 : 1)
                  return (
                    <div
                      key={i}
                      className="mr-compare-row"
                      aria-label={(i ? period : target) + ' ' + fields[k] + ' ' + won(value)}
                    >
                      <div className={'mr-track ' + (signed ? 'mr-signed' : '')}>
                        <i
                          style={{
                            width: size + '%',
                            left: (signed ? 50 : 0) - (n < 0n ? size : 0) + '%',
                            background: i ? '#7651a4' : '#96afa9',
                          }}
                        />
                      </div>
                      <span>{won(value)}</span>
                    </div>
                  )
                })}
              </div>
            ))}
          </figure>
          <details>
            <summary>전체 지표 비교표 보기</summary>
            <div className="mr-scroll">
              <table>
                <thead>
                  <tr>
                    {['금융 지표', target, period, '증감', '증감률'].map((k) => (
                      <th key={k}>{k}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(Object.keys(fields) as (keyof typeof fields)[]).map((k) => (
                    <tr key={k}>
                      <td>{fields[k]}</td>
                      <td>{won(b[k])}</td>
                      <td>{won(a[k])}</td>
                      <td>{won(diff(a[k], b[k]))}</td>
                      <td>{percent(diff(a[k], b[k]), b[k])}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      ) : (
        <p>비교 자료 조회 중…</p>
      )}
      <button className="mr-link" onClick={() => expand(!trend)}>
        {trend ? '추세 차트 접기' : '추세 차트 보기'}
      </button>
      {trend &&
        (series.length > 1 ? (
          <figure>
            <figcaption>확인 가능한 기간의 소비 지출</figcaption>
            <svg className="chart-draw" viewBox="0 0 600 145" role="img" aria-label="소비 지출 추세">
              {series.map((v, i) => {
                const x = 40 + (i * 515) / (series.length - 1),
                  y = 62 - (Number(v.v) / peak) * 48
                return (
                  <g key={v.p}>
                    {i > 0 && (
                      <line
                        x1={40 + ((i - 1) * 515) / (series.length - 1)}
                        y1={62 - (Number(series[i - 1].v) / peak) * 48}
                        x2={x}
                        y2={y}
                        stroke="#7544b5"
                      />
                    )}
                    <circle cx={x} cy={y} r="4" fill="#7544b5">
                      <title>{won(v.v)}</title>
                    </circle>
                    <text x={x} y="132" textAnchor="middle" fontSize="12">
                      {v.p}
                    </text>
                  </g>
                )
              })}
            </svg>
          </figure>
        ) : (
          <p>추세를 표시할 기간 자료가 부족합니다.</p>
        ))}
    </section>
  )
}
