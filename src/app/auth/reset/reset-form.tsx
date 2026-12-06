'use client'

import { useRouter } from 'next/navigation'
import { useState, type FormEvent } from 'react'
import { authMessage, browserClient } from '@/lib/supabase/browser'

/** Sets a new password after the reset mail's link signed the user in. */
export default function ResetForm() {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const password = String(form.get('password') ?? '')
    if (password !== form.get('confirm')) return setError('두 비밀번호가 다릅니다.')
    const supabase = browserClient()
    if (!supabase) return setError('Supabase 연결이 설정되지 않았습니다.')
    setBusy(true)
    setError('')
    const { error } = await supabase.auth.updateUser({ password }).catch(() => ({ error: { message: 'network' } }))
    setBusy(false)
    if (error) return setError('code' in error ? authMessage(error) : '저장하지 못했습니다. 링크가 만료되었다면 재설정 메일을 다시 받으세요.')
    router.replace('/')
    router.refresh()
  }

  return <>
    <h1 id="login-title">새 비밀번호</h1>
    <form className="login-form" onSubmit={submit}>
      <label>새 비밀번호<input name="password" type="password" minLength={8} required autoComplete="new-password" autoFocus /></label>
      <label>새 비밀번호 확인<input name="confirm" type="password" minLength={8} required autoComplete="new-password" /></label>
      {error && <p className="login-error" role="alert">{error}</p>}
      <button type="submit" disabled={busy}>{busy ? '저장 중…' : '비밀번호 저장'}</button>
    </form>
  </>
}
