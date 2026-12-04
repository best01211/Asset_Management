import Link from 'next/link'
import { createClient } from '@/lib/supabase/server'
import FinanceSidebar from '../finance-sidebar'
import AssistantChat from './chat'
import '../dashboard.css'
import './assistant.css'

export const metadata = { title: 'AI 금융 비서 | 개인 금융 관리' }
export const dynamic = 'force-dynamic'

// Phones open the assistant here; `from` is the screen to go back to and `q` a question draft from that screen.
export default async function Page({ searchParams }: { searchParams: Promise<{ mode?: string; from?: string; q?: string }> }) {
  const { mode, from, q } = await searchParams
  const demo = mode === 'demo' || (mode !== 'connected' && !(await createClient()))
  const back = typeof from === 'string' && from.startsWith('/') && !from.startsWith('//') && !from.startsWith('/assistant') ? from : demo ? '/demo' : '/'
  return <div className="shell demo-dashboard as-shell">
    <FinanceSidebar demo={demo} current="assistant" />
    <main className="content as-page-main">
      <AssistantChat variant="page" demo={demo} draft={typeof q === 'string' && q ? { text: q.slice(0, 500), at: 0 } : null}
        closeControl={<Link className="button outline as-back" href={back}>← 이전 화면</Link>} />
    </main>
  </div>
}
