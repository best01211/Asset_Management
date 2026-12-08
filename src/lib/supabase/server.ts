// Example Next.js App Router server client. Adapt to your app's existing auth helper.
import { createServerClient } from '@supabase/ssr'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { cookies, headers } from 'next/headers'

// The Android app signs in with Supabase and sends its access token as `Authorization: Bearer <token>`.
// Browsers never send that header on their own, so the web keeps using its session cookies.
async function bearerToken() {
  try {
    return (await headers()).get('authorization')?.match(/^Bearer ([^\s,]+)$/i)?.[1]
  } catch {
    return undefined
  }
}

export async function createClient(accessToken?: string) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  if (!url || !key) return null

  const token = accessToken ?? await bearerToken()
  if (token) {
    const client = createSupabaseClient(url, key, {
      global: { headers: { Authorization: 'Bearer ' + token } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    // A token client keeps no session, so routes that call getUser() without an argument check this token.
    const getUser = client.auth.getUser.bind(client.auth)
    client.auth.getUser = (jwt?: string) => getUser(jwt ?? token)
    return client
  }

  const cookieStore = await cookies()
  return createServerClient(
    url,
    key,
    {
      cookies: {
        getAll() { return cookieStore.getAll() },
        setAll(items) {
          try {
            items.forEach(({ name, value, options }) => cookieStore.set(name, value, options))
          } catch {
            // Next.js may disallow setting cookies outside writable contexts.
            // Configure a token-refresh Proxy per Supabase SSR documentation.
          }
        },
      },
    }
  )
}
