/** Error reports go to the Vercel function logs as one JSON line, so they can be searched there.
 * They never carry request headers, cookies, query strings or form contents. */
export type ErrorReport = { source: string; message: string; digest?: string; path?: string }

export const clip = (value: unknown, length: number) => (typeof value === 'string' ? value.slice(0, length) : undefined)

/** Path only: a query string can hold dates, names or amounts the user typed. */
export const pathOnly = (value: string) => value.split(/[?#]/)[0].slice(0, 200)

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.name + ': ' + error.message : String(error)
}

export function errorDigest(error: unknown) {
  return typeof error === 'object' && error !== null && 'digest' in error ? String(error.digest) : undefined
}

/** A page animation the browser dropped because the next one started, as when moving between screens quickly.
 * React still reports it, but the new screen is shown as usual. Other aborts, such as a stopped request, are kept. */
export function isSkippedTransition(error: unknown) {
  return error instanceof Error && error.name === 'AbortError' && /transition/i.test(error.message)
}

let sent = 0

/** Sends a browser error to the server log. At most 5 per page load, so a loop cannot flood the log. */
export function reportClientError(source: string, error: unknown) {
  if (typeof window === 'undefined' || sent >= 5 || isSkippedTransition(error)) return
  sent += 1
  const report: ErrorReport = {
    source, message: errorMessage(error).slice(0, 500), digest: errorDigest(error), path: pathOnly(window.location.pathname),
  }
  fetch('/api/client-errors', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(report), keepalive: true,
  }).catch(() => {})
}
