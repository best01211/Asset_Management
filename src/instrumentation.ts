import type { Instrumentation } from 'next'
import { errorDigest, errorMessage, pathOnly } from '@/lib/error-report'

/** Server errors from pages, route handlers and the proxy, as one JSON line in the Vercel logs.
 * The digest matches the code shown on the error screen. Headers are left out: they hold the session cookie. */
export const onRequestError: Instrumentation.onRequestError = (error, request, context) => {
  console.error(JSON.stringify({
    type: 'server_error', digest: errorDigest(error), message: errorMessage(error).slice(0, 500),
    method: request.method, path: pathOnly(request.path), route: context.routePath, kind: context.routeType,
  }))
}
