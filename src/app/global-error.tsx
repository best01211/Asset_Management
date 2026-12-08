'use client'

import { useEffect } from 'react'
import { errorDigest, reportClientError } from '@/lib/error-report'

/** Replaces the root layout when it fails, so it carries its own document and plain styles. */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => { reportClientError('root', error) }, [error])
  const digest = errorDigest(error)
  return <html lang="ko">
    <body style={{ margin: 0, fontFamily: 'system-ui, sans-serif', background: '#f6f7f9', color: '#1f2933' }}>
      <title>오류 | 개인 금융 관리</title>
      <main style={{ maxWidth: 480, margin: '15vh auto', padding: 24, background: '#fff', borderRadius: 12 }}>
        <h1 style={{ fontSize: 20 }}>앱을 불러오지 못했습니다</h1>
        <p>잠시 후 다시 시도해 주세요.</p>
        {digest && <p><small>오류 코드 {digest}</small></p>}
        <button type="button" onClick={() => retry()} style={{ padding: '8px 16px' }}>다시 시도</button>
      </main>
    </body>
  </html>
}
