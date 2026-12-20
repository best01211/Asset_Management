import './collection-alert.css'

// What notification_collection_status returns: whether the phone app still collects card and bank notifications.
export type CollectionStatus = {
  status: 'ok' | 'collector_off' | 'no_notifications'
  last_heartbeat_at: string | null
  last_notification_at: string | null
  listener_enabled: boolean | null
}

const seoulTime = new Intl.DateTimeFormat('ko-KR', {
  month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Seoul',
})

// The page is rendered on the server for every visit, so the time since is counted from that visit.
function since(value: string) {
  const hours = Math.max(0, Math.floor((Date.now() - Date.parse(value)) / 3_600_000))
  return hours < 48 ? hours + '시간 전' : Math.floor(hours / 24) + '일 전'
}

function when(label: string, value: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return <>{label} 기록 없음</>
  return <>{label} <time dateTime={value} title={seoulTime.format(Date.parse(value))}>{since(value)}</time></>
}

function message(state: CollectionStatus) {
  if (state.status === 'no_notifications') return {
    title: '하루 넘게 결제 알림이 없어요',
    detail: when('마지막 알림', state.last_notification_at),
    action: '결제가 있었다면 카드·은행 앱 알림이 켜져 있는지 봐 주세요.',
  }
  if (!state.last_heartbeat_at) return {
    title: '폰 앱의 신호를 아직 받지 못했어요',
    detail: when('마지막 알림', state.last_notification_at),
    action: '폰에서 최신 앱을 열어 주세요.',
  }
  if (state.listener_enabled === false) return {
    title: '폰 앱의 알림 접근이 꺼져 있어요',
    detail: when('마지막 앱 신호', state.last_heartbeat_at),
    action: '폰 설정에서 이 앱의 알림 접근을 다시 켜 주세요.',
  }
  return {
    title: '알림 수집이 멈춘 것 같아요',
    detail: when('마지막 앱 신호', state.last_heartbeat_at),
    action: '폰에서 앱을 열고, 배터리 최적화를 꺼 주세요.',
  }
}

// A thin band above the home grid while the phone is not collecting; nothing when collection is fine or unknown.
export function CollectionAlert({ state }: { state: CollectionStatus | null | undefined }) {
  if (!state || (state.status !== 'collector_off' && state.status !== 'no_notifications')) return null
  const { title, detail, action } = message(state)
  return <section className="collection-alert" data-status={state.status} role="status" aria-label="알림 수집 상태">
    <svg className="collection-alert-icon" viewBox="0 0 20 20" aria-hidden="true">
      <path d="M10 2.5 18.5 17h-17Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M10 8v4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="10" cy="14.6" r=".95" fill="currentColor" />
    </svg>
    <p className="collection-alert-text">
      <strong>{title}</strong>
      <span className="collection-alert-detail">{detail}</span>
      <span className="collection-alert-action">{action}</span>
    </p>
  </section>
}
