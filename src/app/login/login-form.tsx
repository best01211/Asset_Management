'use client'

import { useState, type FormEvent } from 'react'
import { authMessage, browserClient } from '@/lib/supabase/browser'

// The only account is created in the Supabase dashboard, so this screen has no sign-up.
type Mode = 'login' | 'reset'

export default function LoginForm({ next, linkError }: { next: string; linkError: boolean }) {
  const [mode, setMode] = useState<Mode>('login')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(linkError ? '링크가 만료되었거나 이미 사용되었습니다. 다시 시도하세요.' : '')
  const [notice, setNotice] = useState('')

  function switchTo(value: Mode) {
    setMode(value)
    setError('')
    setNotice('')
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const email = String(form.get('email') ?? '').trim()
    const supabase = browserClient()
    if (!supabase) return setError('Supabase 연결이 설정되지 않았습니다.')
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (mode === 'login') {
        const { error } = await supabase.auth.signInWithPassword({ email, password: String(form.get('password') ?? '') })
        if (error) return setError(authMessage(error))
        window.location.assign(next)
        return
      }
      const redirectTo = location.origin + '/auth/callback?next=' + encodeURIComponent('/auth/reset')
      const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo })
      if (error) return setError(authMessage(error))
      setNotice(email + '로 비밀번호 재설정 메일을 보냈습니다. 메일의 링크를 눌러 새 비밀번호를 정하세요.')
    } catch {
      setError('서버에 연결하지 못했습니다. 잠시 뒤 다시 시도하세요.')
    } finally {
      setBusy(false)
    }
  }

  return <>
    <h1 id="login-title">{mode === 'login' ? '로그인' : '비밀번호 재설정'}</h1>
    {mode === 'reset' && <p className="login-intro">계정 이메일로 재설정 링크를 보냅니다.</p>}
    <form className="login-form" onSubmit={submit}>
      <label>이메일<input name="email" type="email" autoComplete="email" required autoFocus /></label>
      {mode === 'login' && <label>비밀번호<input name="password" type="password" required autoComplete="current-password" /></label>}
      {error && <p className="login-error" role="alert">{error}</p>}
      {notice && <p className="login-notice" role="status">{notice}</p>}
      <button type="submit" disabled={busy}>{busy ? '처리 중…' : mode === 'login' ? '로그인' : '재설정 메일 보내기'}</button>
    </form>
    <div className="login-links">
      {mode === 'login'
        ? <button type="button" className="link" onClick={() => switchTo('reset')}>비밀번호를 잊으셨나요?</button>
        : <button type="button" className="link" onClick={() => switchTo('login')}>로그인으로 돌아가기</button>}
    </div>
  </>
}
