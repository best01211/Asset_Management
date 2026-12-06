import { NextResponse, type NextRequest } from 'next/server'
import { createClient } from '@/lib/supabase/server'

// Sign out from the sidebar. POST only, so a link or prefetch cannot end the session.
export async function POST(request: NextRequest) {
  const supabase = await createClient()
  if (supabase) await supabase.auth.signOut()
  return NextResponse.redirect(new URL('/login', request.url), { status: 303 })
}
