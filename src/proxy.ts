import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

// Only the signed-in owner may use the app. Every page, sample mode included, needs a session; without one the
// visitor is sent to /login. API routes check the session (or a bearer token from the Android app) themselves.
// Running here also refreshes the Supabase session cookies before pages read them.
const open = (path: string) => path === '/login' || path.startsWith('/auth/')

export async function proxy(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  // Local preview without Supabase settings keeps working on sample data.
  if (!url || !key) return NextResponse.next()

  let response = NextResponse.next({ request })
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(items, headers) {
        items.forEach(({ name, value }) => request.cookies.set(name, value))
        response = NextResponse.next({ request })
        items.forEach(({ name, value, options }) => response.cookies.set(name, value, options))
        Object.entries(headers).forEach(([name, value]) => response.headers.set(name, value))
      },
    },
  })
  const { data: { user } } = await supabase.auth.getUser()
  const path = request.nextUrl.pathname

  const send = (to: URL) => {
    const redirect = NextResponse.redirect(to)
    response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie))
    return redirect
  }
  if (!user && !open(path)) {
    const to = new URL('/login', request.url)
    if (path !== '/') to.searchParams.set('next', path + request.nextUrl.search)
    return send(to)
  }
  if (user && path === '/login') return send(new URL('/', request.url))
  return response
}

export const config = {
  matcher: ['/((?!api/|_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|svg|ico|webp|txt)$).*)'],
}
