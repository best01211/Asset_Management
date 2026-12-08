'use client'

import Link from 'next/link'
import { useEffect } from 'react'
import { errorDigest, reportClientError } from '@/lib/error-report'

/** Shown when a page fails to render. The error is sent to the server log; the code matches its log line. */
export default function PageError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => { reportClientError('page', error) }, [error])
  const digest = errorDigest(error)
  return <main className="error-screen">
    <section className="panel" aria-labelledby="error-title">
      <h1 id="error-title">화면을 불러오지 못했습니다</h1>
      <p>잠시 후 다시 시도해 주세요. 입력하던 내용은 저장되지 않았을 수 있습니다.</p>
      {digest && <p><small>오류 코드 {digest}</small></p>}
      <div className="row-actions">
        <button type="button" onClick={() => retry()}>다시 시도</button>
        <Link className="button outline" href="/">홈으로</Link>
      </div>
    </section>
  </main>
}
