'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent, ReactNode } from 'react'
import { parseArguments, runTool, safeHref, toolLabels, type Card } from '@/lib/assistant'
import { AssistantError, loadSnapshot, post, readDemoMessages, readServerState, writeDemoMessages, type Message } from './data'

const suggestions = [
  { tag: '월간 코칭', text: '이번 달 소비 어때? 줄일 만한 부분도 알려줘' },
  { tag: '내 데이터', text: '지난달 외식비 얼마 썼어?' },
  { tag: '거래 찾기', text: '최근 3개월 동안 5만 원 이상 쓴 거래 찾아줘' },
  { tag: '카드 추천', text: '마트에서 8만 원 결제하면 어떤 카드가 좋아?' },
]
const number = new Intl.NumberFormat('ko-KR')
const won = (amount: string, sign?: '+' | '−') => {
  const value = BigInt(amount)
  const negative = value < 0n
  return (sign ?? (negative ? '−' : '')) + number.format(negative ? -value : value) + '원'
}

function CardLink({ card, onNavigate }: { card: Card; onNavigate?: () => void }) {
  if (!safeHref(card.href)) return null
  return <Link className="as-card-link" href={card.href} onClick={onNavigate}>{card.link ?? '자세히 보기'} <span aria-hidden="true">→</span></Link>
}

function AnswerCard({ card, onNavigate }: { card: Card; onNavigate?: () => void }) {
  if (card.kind === 'metrics') return <div className="as-card">
    <dl className="as-metrics">{card.items.map((item, i) => <div key={i}>
      <dt>{item.label}</dt>
      <dd className="as-amount">{won(item.amount)}</dd>
      {item.note && <dd className="as-note" data-tone={item.tone}>{item.note}</dd>}
    </div>)}</dl>
    <CardLink card={card} onNavigate={onNavigate} />
  </div>
  if (card.kind === 'list') return <div className="as-card">
    <h4>{card.title}</h4>
    <ul className="as-rows">{card.rows.map((row, i) => <li key={i}>
      <span><strong>{row.label}</strong><small>{row.detail}</small></span>
      <b data-sign={row.sign === '+' ? 'plus' : undefined}>{won(row.amount, row.sign)}</b>
    </li>)}</ul>
    {card.note && <p className="as-card-note">{card.note}</p>}
    <CardLink card={card} onNavigate={onNavigate} />
  </div>
  return <div className="as-card">
    <h4>{card.title}</h4>
    <ul className="as-progress">{card.items.map((item, i) => <li key={i}>
      <span className="as-progress-head"><strong>{item.label}</strong><b>{item.percent}%</b></span>
      <span className="as-bar" role="progressbar" aria-label={item.label + ' 진행률'} aria-valuemin={0} aria-valuemax={100} aria-valuenow={item.percent}>
        <span style={{ width: item.percent + '%' }} /></span>
      <small>{item.detail}</small>
    </li>)}</ul>
    <CardLink card={card} onNavigate={onNavigate} />
  </div>
}

function Bubble({ message, onNavigate }: { message: Message; onNavigate?: () => void }) {
  if (message.role === 'user') return <li className="as-message as-user"><p>{message.content}</p></li>
  return <li className="as-message as-bot">
    <span className="as-avatar" aria-hidden="true">AI</span>
    <div className="as-answer">
      <p>{message.content}</p>
      {message.cards.length > 0 && <div className="as-cards">{message.cards.map((card, i) => <AnswerCard key={i} card={card} onNavigate={onNavigate} />)}</div>}
    </div>
  </li>
}

type Status = 'loading' | 'ready' | 'auth' | 'error'

/** The conversation itself. `dialog` sits in the PC window over the current page; `page` is the mobile chat screen. */
export default function AssistantChat({ variant, demo: startDemo, draft, onNavigate, closeControl }: {
  variant: 'dialog' | 'page'; demo: boolean; draft?: { text: string; at: number } | null
  onNavigate?: () => void; closeControl?: ReactNode
}) {
  const [demo, setDemo] = useState(startDemo)
  const [status, setStatus] = useState<Status>('loading')
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [usage, setUsage] = useState<{ asked: number; limit: number } | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)
  const log = useRef<HTMLOListElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    let live = true
    async function start() {
      if (startDemo) { setMessages(readDemoMessages()); setStatus('ready'); return }
      try {
        const state = await readServerState()
        if (!live) return
        setMessages(state.messages)
        setUsage({ asked: state.askedToday, limit: state.limit })
        setStatus('ready')
        if (!state.configured) setError('AI 비서가 아직 설정되지 않았습니다. 서버 환경 변수 OPENAI_API_KEY를 확인하세요.')
      } catch (problem) {
        if (!live) return
        const code = problem instanceof AssistantError ? problem.code : ''
        if (code === 'SUPABASE_NOT_CONFIGURED') { setDemo(true); setMessages(readDemoMessages()); setStatus('ready') }
        else if (code === 'UNAUTHORIZED') setStatus('auth')
        else { setError(problem instanceof Error ? problem.message : '대화 기록을 불러오지 못했습니다.'); setStatus('error') }
      }
    }
    void start()
    return () => { live = false }
  }, [startDemo])

  useEffect(() => {
    if (!draft?.text) return
    queueMicrotask(() => { setInput(draft.text); field.current?.focus() })
  }, [draft])

  useEffect(() => {
    log.current?.lastElementChild?.scrollIntoView({ block: 'end' })
  }, [messages, busy])

  function useSample() {
    setDemo(true)
    setMessages(readDemoMessages())
    setError('')
    setStatus('ready')
  }

  async function ask(question: string) {
    const text = question.trim()
    if (!text || busy) return
    if (text.length > 500) { setError('질문은 500자 이내로 입력하세요.'); return }
    const requestId = crypto.randomUUID()
    const before = messages
    const asked: Message = { id: requestId + '-q', role: 'user', content: text, cards: [] }
    setMessages([...before, asked])
    setInput('')
    setError('')
    setBusy('데이터를 불러오는 중')
    try {
      const snapshot = await loadSnapshot(demo)
      const steps: Record<string, unknown>[] = []
      const cards: Card[] = []
      const history = before.slice(-6).map(({ role, content }) => ({ role, content }))
      const categories = snapshot.categories.map((c) => c.name)
      for (let round = 0; round < 5; round++) {
        setBusy(round ? '답변을 정리하는 중' : '질문을 이해하는 중')
        const result = await post({ action: 'ask', mode: demo ? 'demo' : 'connected', request_id: requestId, question: text, history, steps, cards, categories })
        if (result.type === 'answer') {
          const answer: Message = { id: requestId + '-a', role: 'assistant', content: result.answer, cards }
          setMessages((current) => {
            const next = [...current, answer]
            if (demo) writeDemoMessages(next)
            return next
          })
          if (!demo) setUsage((u) => u && { ...u, asked: u.asked + 1 })
          if (!demo && result.saved === false) setError('답변은 받았지만 대화 기록에 저장하지 못했습니다.')
          return
        }
        steps.push(result.message)
        for (const call of result.message.tool_calls as { id: string; function: { name: string; arguments: string } }[]) {
          setBusy(toolLabels[call.function.name] ?? '데이터를 확인하는 중')
          const output = runTool(call.function.name, parseArguments(call.function.arguments), snapshot)
          for (const card of output.cards) if (cards.length < 8) cards.push(card)
          steps.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(output.output).slice(0, 8000) })
        }
      }
      throw new AssistantError('ASSISTANT_UPSTREAM_FAILED', '답변을 만들지 못했습니다. 질문을 조금 더 구체적으로 바꿔 보세요.')
    } catch (problem) {
      setMessages(before)
      setInput(text)
      setError(problem instanceof Error ? problem.message : '질문을 처리하지 못했습니다.')
    } finally {
      setBusy(null)
    }
  }

  async function clear() {
    setConfirmClear(false)
    setError('')
    try {
      if (demo) writeDemoMessages([])
      else await post({ action: 'clear' })
      setMessages([])
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : '대화를 지우지 못했습니다.')
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    void ask(input)
  }
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void ask(input)
    }
  }

  const limitReached = !demo && usage !== null && usage.asked >= usage.limit
  return <section className={'as-chat as-' + variant} aria-labelledby="as-title">
    <header className="as-header">
      <div className="as-title">
        <h2 id="as-title">AI 금융 비서</h2>
        {status === 'ready' && <span className="as-source">{demo ? '샘플 데이터' : '내 원장 데이터'}</span>}
      </div>
      <div className="as-actions">
        {status === 'ready' && messages.length > 0 && (confirmClear
          ? <span className="as-confirm" role="group" aria-label="대화 지우기 확인">
            <span>대화를 모두 지울까요?</span>
            <button type="button" className="as-danger" onClick={() => void clear()}>지우기</button>
            <button type="button" className="outline" onClick={() => setConfirmClear(false)}>취소</button>
          </span>
          : <button type="button" className="outline" onClick={() => setConfirmClear(true)} disabled={!!busy}>새 대화</button>)}
        {closeControl}
      </div>
    </header>

    <div className="as-body">
      {status === 'loading' && <p className="as-status" role="status">대화를 불러오는 중입니다.</p>}
      {status === 'auth' && <div className="as-empty">
        <p>내 데이터로 물어보려면 로그인한 사용자 세션이 필요합니다.</p>
        <button type="button" onClick={useSample}>샘플 데이터로 써 보기</button>
      </div>}
      {status === 'ready' && messages.length === 0 && !busy && <div className="as-empty">
        <p className="as-empty-title">무엇이든 물어보세요</p>
        <p>숫자는 확정 원장에서 계산해 카드로 보여 드리고, 거래는 바꾸지 않습니다.</p>
        <ul className="as-suggestions">{suggestions.map((s) => <li key={s.text}>
          <button type="button" onClick={() => void ask(s.text)} disabled={limitReached}><small>{s.tag}</small><span>{s.text}</span></button>
        </li>)}</ul>
      </div>}
      {status === 'ready' && (messages.length > 0 || busy) && <ol className="as-log" ref={log} role="log" aria-label="대화" aria-live="polite">
        {messages.map((m) => <Bubble key={m.id} message={m} onNavigate={onNavigate} />)}
        {busy && <li className="as-message as-bot as-pending">
          <span className="as-avatar" aria-hidden="true">AI</span>
          <p role="status"><span className="as-dots" aria-hidden="true"><i /><i /><i /></span>{busy}</p>
        </li>}
      </ol>}
    </div>

    {status === 'ready' && <form className="as-composer" onSubmit={submit}>
      {error && <p className="as-error" role="alert">{error}</p>}
      <div className="as-input">
        <label className="sr-only" htmlFor={'as-question-' + variant}>질문</label>
        <textarea id={'as-question-' + variant} ref={field} rows={variant === 'page' ? 1 : 2} maxLength={500} value={input}
          placeholder={limitReached ? '오늘 질문 횟수를 모두 썼습니다.' : '예: 이번 달 카페에 얼마 썼어?'}
          onChange={(e) => setInput(e.target.value)} onKeyDown={keyDown} disabled={limitReached} />
        <button type="submit" disabled={!input.trim() || !!busy || limitReached}>보내기</button>
      </div>
      <p className="as-hint">
        Enter로 보내고 Shift+Enter로 줄을 바꿉니다.{usage && !demo ? ` 오늘 ${usage.asked}/${usage.limit}회` : ''} 질문에 필요한 합계와 거래 일부만 AI에 전달합니다.
      </p>
    </form>}
  </section>
}
