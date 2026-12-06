'use client'

import { usePathname, useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import AssistantChat from './assistant/chat'
import './assistant/assistant.css'

const mobileQuery = '(max-width: 760px)'
const sampleMode = () => location.pathname.startsWith('/demo') || new URLSearchParams(location.search).get('mode') === 'demo'

/** PC opens the assistant in a large window over the current page; phones go to the chat page. */
export default function AssistantLauncher() {
  const router = useRouter()
  const pathname = usePathname()
  const dialog = useRef<HTMLDialogElement>(null)
  const [session, setSession] = useState<{ demo: boolean } | null>(null)
  const [draft, setDraft] = useState<{ text: string; at: number } | null>(null)

  function open(text?: string) {
    const demo = sampleMode()
    if (window.matchMedia(mobileQuery).matches) {
      const query = new URLSearchParams({ from: location.pathname + location.search })
      if (demo) query.set('mode', 'demo')
      if (text) query.set('q', text)
      router.push('/assistant?' + query)
      return
    }
    // Keep the open conversation when reopening in the same mode.
    setSession((current) => current?.demo === demo ? current : { demo })
    if (text) setDraft({ text, at: Date.now() })
    if (!dialog.current?.open) dialog.current?.showModal()
  }

  useEffect(() => {
    const listen = (event: Event) => {
      const text: unknown = (event as CustomEvent).detail
      open(typeof text === 'string' ? text : undefined)
    }
    window.addEventListener('finance-assistant:open', listen)
    return () => window.removeEventListener('finance-assistant:open', listen)
  })

  if (pathname === '/assistant' || pathname === '/login' || pathname.startsWith('/auth/')) return null
  return <>
    <button className="chatbot-launcher" type="button" aria-label="AI 금융 비서 열기" aria-haspopup="dialog"
      aria-controls="finance-assistant" onClick={() => open()}>
      <span className="chatbot-logo" aria-hidden="true"><span /></span>
    </button>
    <dialog ref={dialog} id="finance-assistant" className="finance-assistant" aria-label="AI 금융 비서"
      onClick={(event) => { if (event.target === dialog.current) dialog.current?.close() }}>
      {session && <AssistantChat key={session.demo ? 'demo' : 'connected'} variant="dialog" demo={session.demo} draft={draft}
        onNavigate={() => dialog.current?.close()}
        closeControl={<button type="button" className="outline" onClick={() => dialog.current?.close()} aria-label="AI 금융 비서 닫기">닫기</button>} />}
    </dialog>
  </>
}
