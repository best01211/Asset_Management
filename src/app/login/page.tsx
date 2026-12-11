import type { Metadata } from 'next'
import LoginForm from './login-form'
import { safeNext } from '@/lib/supabase/browser'
import './login.css'

export const metadata: Metadata = { title: '로그인 | 개인 금융 관리' }

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next, error } = await searchParams
  return <main className="login-shell">
    <section className="login-card" aria-labelledby="login-title">
      <div className="login-brand"><span className="brand-art" aria-hidden="true" /><strong>자산 관리</strong></div>
      <LoginForm next={safeNext(next)} linkError={error === 'link'} />
    </section>
    <p className="login-foot">본인만 쓰는 개인 금융 관리 앱입니다.</p>
  </main>
}
