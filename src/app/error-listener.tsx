'use client'

import { useEffect } from 'react'
import { reportClientError } from '@/lib/error-report'

/** Browser errors outside rendering (event handlers, failed promises) that no error screen catches. */
export default function ErrorListener() {
  useEffect(() => {
    const onError = (event: ErrorEvent) => reportClientError('window', event.error ?? event.message)
    const onRejection = (event: PromiseRejectionEvent) => reportClientError('promise', event.reason)
    window.addEventListener('error', onError)
    window.addEventListener('unhandledrejection', onRejection)
    return () => {
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onRejection)
    }
  }, [])
  return null
}
