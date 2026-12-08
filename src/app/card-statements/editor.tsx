import { useRef, useState } from 'react'
import {
  kinds,
  cycleDates,
  linesTotal,
  matchLines,
  scheduledLines,
  won,
  type Line,
  type Statement,
  type Workspace,
} from '@/lib/card-statements'
import { sources } from './data'
import { importFile, template } from './import-file'
import { monthEnd } from '@/lib/home-dates'
import MoneyInput from '../money-input'

export function Editor({
  initial,
  data,
  month,
  demo,
  onSave,
}: {
  initial?: Statement
  data: Workspace
  month: string
  demo: boolean
  onSave: (s: Statement) => Promise<void>
}) {
  const cards = data.accounts.filter((a) => a.kind === 'liability')
  const [s, set] = useState<Statement>(() =>
    initial
      ? { ...initial, start: initial.start || month + '-01', end: initial.end || monthEnd(month + '-01') }
      : {
          id: crypto.randomUUID(),
          month,
          card_id: cards[0]?.id || '',
          ...cycleDates(data, month, cards[0]?.id || ''),
          stage: 'estimate',
          billed: '0',
          paid: '0',
          revision: 0,
          source: '사용자 확인',
          items: [],
          hash: '',
        },
  )
  const [mode, setMode] = useState(initial ? '직접 입력' : '예상 명세서'),
    [verified, verify] = useState(false),
    [error, fail] = useState(''),
    [busy, wait] = useState(false),
    [options, setOptions] = useState<Line[]>([])
  const fileRef = useRef<HTMLInputElement>(null)
  const patch = (changes: Partial<Statement>) => {
    set((prev) => ({ ...prev, ...changes }))
    verify(false)
  }
  async function run(work: () => Promise<void>) {
    wait(true)
    fail('')
    try {
      await work()
    } catch (e) {
      fail(e instanceof Error ? e.message : '처리하지 못했습니다.')
    } finally {
      wait(false)
    }
  }
  async function getLines() {
    if (!s.start || !s.end || s.start > s.end) throw Error('이 카드의 이용 기간을 입력하세요.')
    const lines = scheduledLines(await sources(demo, s), data.installments)
    setOptions(lines)
    return lines
  }
  function item(index: number, changes: Partial<Line>) {
    patch({ items: s.items.map((l, i) => (i === index ? { ...l, ...changes } : l)) })
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void run(async () => {
          if (s.start > s.end || !s.due.startsWith(month)) throw Error('이용 기간과 납부월을 확인하세요.')
          if (s.stage === 'confirmed' && !verified) throw Error('카드사 확정 정보를 확인하세요.')
          if (s.items.length > 100) throw Error('한 명세서에 최대 100개 항목을 등록할 수 있습니다.')
          await onSave(s)
        })
      }}
    >
      <fieldset disabled={busy} className="cs-fields">
        {!initial && (
          <label>
            등록 방식
            <select
              value={mode}
              onChange={(e) => {
                setMode(e.target.value)
                patch({
                  stage:
                    e.target.value === '예상 명세서'
                      ? 'estimate'
                      : e.target.value === '파일 가져오기'
                        ? 'review'
                        : 'confirmed',
                  items: [],
                  hash: '',
                })
              }}
            >
              {['예상 명세서', '파일 가져오기', '직접 입력'].map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
        )}
        <label>
          카드
          <select
            required
            disabled={!!initial}
            value={s.card_id}
            onChange={(e) => {
              patch({
                card_id: e.target.value,
                ...cycleDates(data, month, e.target.value),
                items: [],
                hash: '',
              })
              setOptions([])
            }}
          >
            {cards.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          이용 시작
          <input type="date" required value={s.start} onChange={(e) => patch({ start: e.target.value })} />
        </label>
        <label>
          이용 종료
          <input type="date" required value={s.end} onChange={(e) => patch({ end: e.target.value })} />
        </label>
        <label>
          결제일
          <input type="date" required value={s.due} onChange={(e) => patch({ due: e.target.value })} />
        </label>
        <label>
          납부 계좌
          <select value={s.bank_id || ''} onChange={(e) => patch({ bank_id: e.target.value })}>
            <option value="">미지정</option>
            {data.accounts
              .filter((a) => a.kind === 'asset')
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
          </select>
        </label>
        <label>
          확인 근거
          <input
            required
            maxLength={200}
            value={s.source}
            onChange={(e) => patch({ source: e.target.value })}
          />
        </label>
        <div className="cs-wide iv-tools">
          {mode === '예상 명세서' && (
            <button
              type="button"
              onClick={() =>
                void run(async () => {
                  patch({ items: await getLines(), stage: 'estimate' })
                })
              }
            >
              이용 기간의 거래 불러오기
            </button>
          )}
          <button type="button" className="outline" onClick={() => fileRef.current?.click()}>
            명세서 파일 선택
          </button>
          <a
            download="카드명세서.csv"
            href={'data:text/csv;charset=utf-8,' + encodeURIComponent('\ufeff' + template)}
          >
            CSV 양식
          </a>
          {s.hash && (
            <button className="outline" type="button" onClick={() => patch({ items: [], hash: '' })}>
              가져온 항목 제거
            </button>
          )}
          <input
            ref={fileRef}
            type="file"
            hidden
            accept=".csv,.xlsx,.pdf"
            onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f)
                void run(async () => {
                  const imported = await importFile(f)
                  const meta = imported.metadata
                  if (meta['납부월'] && meta['납부월'] !== month)
                    throw Error('파일의 납부월 ' + meta['납부월'] + '을 선택한 뒤 가져오세요.')
                  const card = meta['카드명'] ? cards.find((a) => a.name === meta['카드명'])?.id : s.card_id
                  if (!card || (initial && card !== initial.card_id))
                    throw Error('파일에 표시된 카드를 확인하세요.')
                  if (meta['청구총액'] && !/^\d{1,18}$/.test(meta['청구총액']))
                    throw Error('파일 청구총액을 확인하세요.')
                  const days = imported.items.map((i) => i.date).sort()
                  const fields = {
                    card_id: card,
                    start: meta['이용시작'] || s.start || days[0],
                    end: meta['이용종료'] || s.end || days[days.length - 1],
                    due: meta['결제일'] || s.due,
                    billed: meta['청구총액'] || s.billed,
                  }
                  const tx = scheduledLines(await sources(demo, { ...s, ...fields }), data.installments)
                  setOptions(tx)
                  patch({
                    ...fields,
                    items: matchLines(imported.items, tx),
                    hash: imported.hash,
                    stage: initial?.stage === 'confirmed' ? 'confirmed' : 'review',
                  })
                })
            }}
          />
        </div>
        <small className="cs-wide">
          CSV·XLSX 첫 시트·같은 쉼표 양식의 텍스트 PDF(5쪽) · 100행, 512KB까지. 날짜는 YYYY-MM-DD, 할인·환불은
          음수로 입력하세요. 원본 파일은 저장하지 않습니다.
        </small>
        <label>
          명세서 상태
          <select
            value={s.stage}
            disabled={initial?.stage === 'confirmed'}
            onChange={(e) => patch({ stage: e.target.value as Statement['stage'] })}
          >
            <option value="estimate">예상</option>
            <option value="review">검토 중</option>
            <option value="confirmed">확정</option>
          </select>
        </label>
        <label>
          카드사 확정 청구액
          <MoneyInput
            required
            pattern="[0-9]{1,18}"
            value={s.billed}
            onChange={(e) => patch({ billed: e.target.value })}
          />
        </label>
        <div className="cs-wide">
          <b>
            청구 항목 {s.items.length}건 · {won(linesTotal(s))}
          </b>
          <p>
            원거래 연결 {s.items.filter((l) => l.tx).length}건 · 미연결 {s.items.filter((l) => !l.tx).length}
            건 · 청구액 차이 {won(BigInt(/^\d+$/.test(s.billed) ? s.billed : '0') - linesTotal(s))}
          </p>
          <button
            type="button"
            className="outline"
            onClick={() => void run(async () => patch({ items: matchLines(s.items, await getLines()) }))}
          >
            원거래 대조
          </button>
          <div className="cs-lines">
            {s.items.map((l, i) => (
              <details key={i}>
                <summary>
                  {l.date} · {l.merchant} · {l.amount === '-' ? '입력 중' : won(l.amount || '0')} ·{' '}
                  {l.tx ? '연결' : l.match || '미연결'}
                </summary>
                <div className="cs-fields">
                  <label>
                    거래일
                    <input
                      required
                      type="date"
                      value={l.date}
                      onChange={(e) => item(i, { date: e.target.value, tx: '' })}
                    />
                  </label>
                  <label>
                    가맹점
                    <input
                      required
                      value={l.merchant}
                      onChange={(e) => item(i, { merchant: e.target.value, tx: '' })}
                    />
                  </label>
                  <label>
                    유형
                    <select
                      value={l.kind}
                      onChange={(e) => item(i, { kind: e.target.value as Line['kind'], tx: '' })}
                    >
                      {kinds.map((k) => (
                        <option key={k}>{k}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    원거래 금액
                    <input
                      required
                      pattern="[0-9]{1,18}"
                      value={l.original}
                      onChange={(e) => item(i, { original: e.target.value, tx: '' })}
                    />
                  </label>
                  <label>
                    청구 금액
                    <input
                      required
                      pattern="-?[0-9]{1,18}"
                      value={l.amount}
                      onChange={(e) => {
                        if (/^-?\d{0,18}$/.test(e.target.value)) item(i, { amount: e.target.value, tx: '' })
                      }}
                    />
                  </label>
                  <label>
                    할부 회차
                    <input value={l.round} onChange={(e) => item(i, { round: e.target.value })} />
                  </label>
                  <label>
                    원거래
                    <select
                      value={l.tx}
                      onChange={(e) =>
                        item(i, { tx: e.target.value, match: e.target.value ? '사용자 연결' : '미연결' })
                      }
                    >
                      <option value="">미연결</option>
                      {l.tx && !options.some((x) => x.tx === l.tx) && <option value={l.tx}>기존 연결</option>}
                      {options.map((x, j) => (
                        <option key={j} value={x.tx}>
                          {x.date} {x.merchant} {won(x.amount)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="outline"
                    onClick={() => patch({ items: s.items.filter((_, j) => i !== j) })}
                  >
                    항목 제외
                  </button>
                </div>
              </details>
            ))}
          </div>
          <button
            type="button"
            className="outline"
            onClick={() =>
              patch({
                items: [
                  ...s.items,
                  {
                    date: s.end,
                    merchant: '',
                    kind: '일시불',
                    original: '0',
                    amount: '0',
                    round: '',
                    tx: '',
                  },
                ],
              })
            }
          >
            항목 추가
          </button>
        </div>
        {s.stage === 'confirmed' && (
          <label className="cs-wide">
            <span>
              <input type="checkbox" required checked={verified} onChange={(e) => verify(e.target.checked)} />{' '}
              카드사 청구액과 결제일을 확인했습니다.
            </span>
          </label>
        )}
        {error && (
          <p role="alert" className="cs-wide">
            {error}
          </p>
        )}
        <button disabled={!cards.length}>{busy ? '처리 중' : '명세서 저장'}</button>
      </fieldset>
    </form>
  )
}
