'use client'
import { useEffect, useRef, type ReactNode } from 'react'

export default function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current
    el?.showModal()
    return () => el?.close()
  }, [])
  return (
    <dialog ref={ref} className="iv-dialog cs-dialog cb-dialog" aria-label={title} onCancel={close}>
      <header>
        <h2>{title}</h2>
        <button className="outline" onClick={close}>
          닫기
        </button>
      </header>
      {children}
    </dialog>
  )
}
