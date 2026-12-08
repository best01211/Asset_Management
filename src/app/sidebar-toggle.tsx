'use client'

import { useEffect, useSyncExternalStore } from 'react'

// Folds the main menu down to its icons. The choice is kept in this browser (localStorage) and applied by the
// root layout's script before the page paints, as data-sidebar="collapsed" on <html>, so pages don't flicker.
const EVENT = 'sidebar-change'
const isCollapsed = () => document.documentElement.dataset.sidebar === 'collapsed'
const subscribe = (notify: () => void) => {
  window.addEventListener(EVENT, notify)
  return () => window.removeEventListener(EVENT, notify)
}

function setCollapsed(collapsed: boolean) {
  if (collapsed) document.documentElement.dataset.sidebar = 'collapsed'
  else delete document.documentElement.dataset.sidebar
  try { localStorage.setItem('sidebar', collapsed ? 'collapsed' : 'open') } catch { /* private mode: keep for this page only */ }
  window.dispatchEvent(new Event(EVENT))
}

export default function SidebarToggle() {
  const collapsed = useSyncExternalStore(subscribe, isCollapsed, () => false)
  useEffect(() => {
    // A folded menu shows only group icons; choosing a group opens the menu so its screens can be picked.
    const open = (event: MouseEvent) => {
      if (isCollapsed() && (event.target as Element | null)?.closest?.('.finance-sidebar summary')) setCollapsed(false)
    }
    document.addEventListener('click', open, true)
    return () => document.removeEventListener('click', open, true)
  }, [])
  const label = collapsed ? '메뉴 펼치기' : '메뉴 접기'
  return <button className="sidebar-fold" type="button" aria-expanded={!collapsed} aria-label={label} title={label}
    onClick={() => setCollapsed(!collapsed)}>
    <span aria-hidden="true">{collapsed ? '›' : '‹'}</span>
  </button>
}
