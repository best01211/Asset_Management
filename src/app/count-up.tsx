'use client'

import { useEffect, useState, useSyncExternalStore } from 'react'

const DURATION = 700
const noSubscribe = () => () => {}
const seenKey = (id: string) => 'motion:count-up:' + id

function canCount(id: string) {
  try {
    return !sessionStorage.getItem(seenKey(id)) && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

// Counts a formatted amount such as "131,300원" up from zero, once per browser tab session. When the amount came
// from the server's HTML it is already on screen, so it is shown as is: counting would make it flash back to zero.
export default function CountUp({ id, text }: { id: string; text: string }) {
  const fromServer = useSyncExternalStore(noSubscribe, () => false, () => true)
  const [progress, setProgress] = useState<number | null>(() => fromServer || !canCount(id) ? null : 0)

  useEffect(() => {
    if (progress !== 0) return
    try { sessionStorage.setItem(seenKey(id), '1') } catch { /* tab storage is optional */ }
    const start = performance.now()
    let frame = requestAnimationFrame(function step(now) {
      const t = Math.min(1, (now - start) / DURATION)
      setProgress(t < 1 ? 1 - (1 - t) ** 3 : null)
      if (t < 1) frame = requestAnimationFrame(step)
    })
    return () => cancelAnimationFrame(frame)
    // Started once, from the zero state; later progress values come from the frame loop itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  const digits = text.match(/[\d,]+/)
  if (progress === null || !digits || digits.index === undefined) return text
  const target = Number(digits[0].replaceAll(',', ''))
  return text.slice(0, digits.index) + Math.round(target * progress).toLocaleString('ko-KR') + text.slice(digits.index + digits[0].length)
}
