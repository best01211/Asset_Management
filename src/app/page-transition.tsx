'use client'

import { ViewTransition } from 'react'
import type { ReactNode } from 'react'
import { usePathname } from 'next/navigation'

// Moving to another screen fades the old one out and lets the new one rise in (motion.css: page-exit, page-enter).
// Keyed by path, so a change of query on the same screen (tabs, filters) keeps its state and does not animate.
// The sidebar carries its own view-transition-name in motion.css, so it stays put while the content changes.
export default function PageTransition({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  return <ViewTransition key={pathname} enter="page-enter" exit="page-exit" default="none">{children}</ViewTransition>
}
