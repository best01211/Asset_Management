import type { Metadata } from 'next'
import ResetForm from './reset-form'
import '../../login/login.css'

export const metadata: Metadata = { title: '새 비밀번호 | 개인 금융 관리' }

export default function ResetPage() {
  return <main className="login-shell">
    <section className="login-card" aria-labelledby="login-title">
      <div className="login-brand"><span className="brand-art" aria-hidden="true" /><strong>자산 관리</strong></div>
      <ResetForm />
    </section>
  </main>
}
