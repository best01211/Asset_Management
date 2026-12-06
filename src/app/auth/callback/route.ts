import { NextResponse, type NextRequest } from 'next/server'
import type { EmailOtpType } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { safeNext } from '@/lib/supabase/browser'

// Landing page of the sign-up confirmation and password reset mails: turns the link into a session cookie.
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const next = safeNext(params.get('next'))
  const supabase = await createClient()
  const code = params.get('code')
  const tokenHash = params.get('token_hash')
  const type = params.get('type') as EmailOtpType | null
  let ok = false
  if (supabase && code) ok = !(await supabase.auth.exchangeCodeForSession(code)).error
  else if (supabase && tokenHash && type) ok = !(await supabase.auth.verifyOtp({ token_hash: tokenHash, type })).error
  const to = new URL(ok ? next : '/login?error=link', request.url)
  return NextResponse.redirect(to)
}
