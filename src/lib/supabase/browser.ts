import { createBrowserClient } from '@supabase/ssr'

/** Browser client for sign-in screens; the session is kept in cookies so server pages and the proxy see it. */
export function browserClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  if (!url || !key) return null
  return createBrowserClient(url, key)
}

/** Keeps a return path inside this site. */
export function safeNext(value: string | null | undefined) {
  return value && value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\') ? value : '/'
}

const messages: Record<string, string> = {
  invalid_credentials: '이메일 또는 비밀번호가 맞지 않습니다.',
  email_not_confirmed: '가입 확인 메일의 링크를 먼저 눌러 주세요.',
  signup_disabled: '새 가입이 막혀 있습니다. 이미 만든 계정으로 로그인하세요.',
  user_already_exists: '이미 가입한 이메일입니다. 로그인하세요.',
  email_exists: '이미 가입한 이메일입니다. 로그인하세요.',
  weak_password: '비밀번호가 너무 약합니다. 8자 이상으로 영문·숫자를 섞어 주세요.',
  same_password: '지금 쓰는 비밀번호와 다른 비밀번호를 입력하세요.',
  over_email_send_rate_limit: '메일을 너무 자주 보냈습니다. 잠시 뒤 다시 시도하세요.',
  over_request_rate_limit: '요청이 너무 많습니다. 잠시 뒤 다시 시도하세요.',
}

export function authMessage(error: { code?: string; message: string }) {
  return (error.code && messages[error.code]) || '처리하지 못했습니다. 잠시 뒤 다시 시도하세요.'
}
