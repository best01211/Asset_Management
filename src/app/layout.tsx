import type { Metadata } from 'next'
import Script from 'next/script'
import type { ReactNode } from 'react'
import AssistantLauncher from './assistant-launcher'
import ErrorListener from './error-listener'
import PageTransition from './page-transition'
import './globals.css'
import './motion.css'

export const metadata: Metadata = {
  title: '개인 금융 관리',
  description: '거래 검토, 자산 및 예산 관리',
}

export default function RootLayout({ children }: { children: ReactNode }) {
  // Applies the folded menu saved by SidebarToggle before the page paints.
  return <html lang="ko" suppressHydrationWarning><body>
    <Script id="sidebar-state" strategy="beforeInteractive">{`try{if(localStorage.getItem('sidebar')==='collapsed')document.documentElement.dataset.sidebar='collapsed'}catch(e){}`}</Script>
    <PageTransition>{children}</PageTransition>
    <AssistantLauncher />
    <ErrorListener />
  </body></html>
}
