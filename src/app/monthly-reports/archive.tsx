'use client'
import { useState, useEffect } from 'react'
import { defaults, templates, sections, documentRows } from '@/lib/period-analysis'
import { closingBasis, type DataRow, type Snapshot } from '@/lib/monthly-report'
import { read } from './data'
import { downloadFile } from './download'
type RecordItem = {
  id: string
  period: string
  version: number | null
  template: string
  format: string
  sections: number[]
  rows: DataRow[]
  created_at: string
  data_as_of?: string
  generation_method?: string
  blob?: Blob
}
async function demoStore<T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('finance-demo-report-files', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('reports', { keyPath: 'id' })
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('reports', mode),
        req = op(tx.objectStore('reports'))
      tx.oncomplete = () => resolve(req.result)
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}
export function Archive({
  demo,
  period,
  snapshot,
  version,
  latest,
  changed,
  previous,
  latestSnapshot,
  onRefresh,
  basisDate,
}: {
  demo: boolean
  period: string
  snapshot: Snapshot
  version: number | null
  latest: number
  changed: boolean | null
  previous?: Snapshot
  basisDate?: string
  onRefresh: () => void
  latestSnapshot?: Snapshot
}) {
  const [editing, edit] = useState(false),
    [template, pick] = useState(0),
    [chosen, select] = useState(defaults(0)),
    [format, fmt] = useState('pdf'),
    [busy, work] = useState(false),
    [error, fail] = useState(''),
    [rev, refresh] = useState(0),
    [records, list] = useState<RecordItem[]>([]),
    [id, focus] = useState(''),
    [ft, filterT] = useState(''),
    [ff, filterF] = useState(''),
    [offset, page] = useState(0),
    [history, all] = useState(false),
    [method, setMethod] = useState('')

  const [regen, setRegen] = useState<{ s: Snapshot; v: number; date?: string } | null>(null),
    [query, search] = useState('')
  const basis = regen?.v ?? version,
    preview = documentRows(period, regen?.s || snapshot, basis, chosen, previous)
  useEffect(() => {
    let live = true
    async function load() {
      const q = new URLSearchParams({
        archive: '1',
        period,
        format: ff,
        template: ft,
        offset: String(offset),
        history: String(history),
        search: query,
        method,
      })
      if (demo)
        return ((await demoStore('readonly', (s) => s.getAll())) as RecordItem[])
          .filter((r) => r.period === period && (!ff || ff === r.format) && (!ft || ft === r.template))
          .sort((a, b) => b.created_at.localeCompare(a.created_at))
          .filter(
            (r) =>
              method !== 'automatic' &&
              (r.period + ' ' + r.template + ' ' + r.format).toLowerCase().includes(query.toLowerCase()),
          )
          .filter((r, i, all) => history || all.findIndex((x) => x.template === r.template) === i)
          .slice(offset, offset + 20)
      const res = await fetch('/api/monthly-reports?' + q, { cache: 'no-store' })
      if (!res.ok) throw Error('보고서 목록을 읽을 수 없습니다.')
      return (await res.json()) as RecordItem[]
    }
    load()
      .then((r) => {
        if (live) list(r)
      })
      .catch((e) => {
        if (live) fail(String(e))
      })
    return () => {
      live = false
    }
  }, [demo, period, ff, ft, offset, rev, method, query, history])
  async function generate() {
    work(true)
    fail('')
    try {
      const item: RecordItem = {
        id: crypto.randomUUID(),
        period,
        version: basis,
        sections: chosen,
        template: templates[template],
        format,
        rows: preview,
        created_at: new Date().toISOString(),
        data_as_of: regen?.date || basisDate || new Date().toISOString(),
      }
      if (demo) {
        item.blob = await (
          await import('./download')
        ).renderDemoFile(period + ' ' + item.template, format, preview)
        await demoStore('readwrite', (s) => s.add(item))
      } else {
        const res = await fetch('/api/monthly-reports', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            id: item.id,
            preview: item.rows,
            period,
            version: basis,
            sections: chosen,
            format,
            template: item.template,
          }),
        })
        if (res.status === 409) {
          onRefresh()
          throw Error('자료가 변경되었습니다. 갱신된 미리보기를 확인한 뒤 다시 생성하세요.')
        }
        if (!res.ok) throw Error('파일 생성 또는 보관에 실패했습니다. 다시 시도하세요.')
      }
      edit(false)
      page(0)
      filterF('')
      filterT('')
      search('')
      setMethod('')
      focus(item.id)
      refresh((n) => n + 1)
    } catch (e) {
      fail(String(e))
    } finally {
      work(false)
    }
  }
  async function download(r: RecordItem) {
    try {
      let blob = r.blob
      if (!blob) {
        const res = await fetch('/api/monthly-reports?archive=1&id=' + r.id)
        if (!res.ok) throw Error('파일을 읽을 수 없습니다.')
        blob = await res.blob()
      }
      downloadFile(period, r.version, r.format, blob)
    } catch (e) {
      fail(String(e))
    }
  }
  const reference = (v: number | null) =>
    v === null
      ? closingBasis(null) + ' · 초안'
      : v !== latest
        ? closingBasis(v) + ' · 이전 버전'
        : changed
          ? closingBasis(v) + ' · 확정 후 변경'
          : closingBasis(v) + ' · 최신 확정본'
  const visible = records,
    selected = visible.find((r) => r.id === id) || visible[0]
  return (
    <section className="iv-panel">
      <header className="iv-header">
        <h2>보고서 관리</h2>
        <button
          onClick={() => {
            setRegen(null)
            edit(true)
          }}
        >
          새 보고서 생성
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      <div className="iv-tools">
        <input
          aria-label="보고서 검색"
          placeholder="보고서 검색"
          value={query}
          onChange={(e) => {
            search(e.target.value)
            page(0)
          }}
        />
        <select
          aria-label="템플릿 필터"
          value={ft}
          onChange={(e) => {
            filterT(e.target.value)
            page(0)
          }}
        >
          <option value="">모든 템플릿</option>
          {templates.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
        <select
          aria-label="파일 형식 필터"
          value={ff}
          onChange={(e) => {
            filterF(e.target.value)
            page(0)
          }}
        >
          <option value="">모든 파일 형식</option>
          {['pdf', 'xlsx', 'csv'].map((f) => (
            <option key={f} value={f}>
              {f.toUpperCase()}
            </option>
          ))}
        </select>
        <select
          aria-label="생성 방식 필터"
          value={method}
          onChange={(e) => {
            setMethod(e.target.value)
            page(0)
          }}
        >
          <option value="">모든 생성 방식</option>
          <option value="manual">수동</option>
          <option value="automatic">자동</option>
        </select>
        <label>
          <input
            type="checkbox"
            checked={history}
            onChange={(e) => {
              all(e.target.checked)
              page(0)
            }}
          />{' '}
          생성 이력 보기
        </label>
      </div>
      <div className="mr-split">
        <div>
          {visible.length ? (
            <table>
              <thead>
                <tr>
                  <th>보고서 이름</th>
                  <th>형식</th>
                  <th>참조 결산</th>
                  <th>생성일</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <button className="mr-link" onClick={() => focus(r.id)}>
                        {r.period} {r.template}
                      </button>
                    </td>
                    <td>{r.format.toUpperCase()}</td>
                    <td>{reference(r.version)}</td>
                    <td>{new Date(r.created_at).toLocaleDateString('ko-KR')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p>이 기간에 생성한 보고서가 없습니다.</p>
          )}
          {(offset > 0 || records.length === 20) && (
            <div>
              <button disabled={!offset} onClick={() => page(offset - 20)}>
                이전
              </button>
              <button disabled={records.length < 20} onClick={() => page(offset + 20)}>
                다음
              </button>
            </div>
          )}
        </div>
        {selected && (
          <aside className="mr-detail">
            <small>생성 완료 · {selected.generation_method === 'automatic' ? '자동' : '수동'}</small>
            <h3>{selected.template}</h3>
            <p>
              {new Date(selected.created_at).toLocaleString('ko-KR')} · {reference(selected.version)}
            </p>
            <p>자료 기준 {new Date(selected.data_as_of || selected.created_at).toLocaleString('ko-KR')}</p>
            <p>{selected.sections.map((i) => sections[i]).join(' · ')}</p>
            <details>
              <summary>저장된 내용 보기</summary>
              <Rows rows={selected.rows} />
            </details>
            <div className="iv-tools">
              <button onClick={() => download(selected)}>{selected.format.toUpperCase()} 다운로드</button>
              <button
                className="outline"
                onClick={async () => {
                  try {
                    if (latest) {
                      const saved = await read(demo, period, latest)
                      const s = saved.saved?.snapshot || latestSnapshot
                      if (!s) throw Error('확정본 조회 실패')
                      setRegen({ s, v: latest, date: saved.saved?.created_at })
                    } else setRegen(null)
                  } catch (e) {
                    fail(String(e))
                    return
                  }
                  pick(templates.indexOf(selected.template))
                  fmt(selected.format)
                  select(selected.sections)
                  edit(true)
                }}
              >
                최신 결산 기준 재생성
              </button>
            </div>
          </aside>
        )}
      </div>
      {editing && (
        <div className="mr-overlay">
          <section role="dialog" aria-modal="true" aria-label="보고서 생성" className="mr-dialog">
            <header className="iv-header">
              <h2>새 보고서 생성</h2>
              <button disabled={busy} onClick={() => edit(false)}>
                닫기
              </button>
            </header>
            <div className="iv-tools">
              <label>
                템플릿{' '}
                <select
                  value={template}
                  onChange={(e) => {
                    const i = Number(e.target.value)
                    pick(i)
                    select(defaults(i))
                  }}
                >
                  {templates.map((t, i) => (
                    <option value={i} key={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                파일 형식{' '}
                <select value={format} onChange={(e) => fmt(e.target.value)}>
                  {['pdf', 'xlsx', 'csv'].map((f) => (
                    <option key={f} value={f}>
                      {f.toUpperCase()}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <details>
              <summary>포함 항목 설정</summary>
              {sections.map((s, i) => (
                <label className="mr-check" key={s}>
                  <input
                    type="checkbox"
                    checked={chosen.includes(i)}
                    onChange={() =>
                      select(chosen.includes(i) ? chosen.filter((n) => n !== i) : [...chosen, i])
                    }
                  />
                  {s}
                </label>
              ))}
            </details>
            <h3>내용 미리보기</h3>
            <p>
              {period} {templates[template]} · {reference(basis)} · {format.toUpperCase()}
            </p>
            <p className="mr-basis-note">{basis === null ? '생성 시점의 최신 거래로 초안을 보관합니다.' : '결산 v' + basis + '을 확정한 당시의 금액으로 파일을 생성합니다.'}</p>
            <Rows rows={preview} />
            {error && <p role="alert">{error}</p>}
            <button disabled={!chosen.length || busy} onClick={generate}>
              {busy ? '생성 중…' : '파일 생성 및 보관'}
            </button>
          </section>
        </div>
      )}
    </section>
  )
}
export function Rows({ rows }: { rows: DataRow[] }) {
  return (
    <table>
      <thead>
        <tr>
          <th>구분</th>
          <th>항목</th>
          <th>금액 또는 값</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([a, b, c], i) => (
          <tr key={i}>
            <td>{a}</td>
            <td>{b}</td>
            <td>{c}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
