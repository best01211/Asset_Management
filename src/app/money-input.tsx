'use client'

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ChangeEvent, InputHTMLAttributes } from 'react'

// A won-amount field that shows thousands separators while typing (100000 → 100,000) but hands the form only the
// digits. It replaces <input inputMode="numeric">:
// - controlled (value + onChange): onChange receives an event whose target.value is the digits;
// - uncontrolled (name + defaultValue): a hidden input of the same name carries the digits for FormData.
// pattern, min, max and maxLength apply to the digits, since the shown text has commas.
type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'inputMode' | 'value' | 'defaultValue'> & {
  value?: string | number | null
  defaultValue?: string | number | null
}

const onlyDigits = (text: string) => text.replace(/\D/g, '')
export const withCommas = (text: string) => /^\d+$/.test(text) ? text.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : text

function placeCaret(input: HTMLInputElement, digitsBefore: number) {
  let seen = 0
  let at = 0
  while (at < input.value.length && seen < digitsBefore) { if (/\d/.test(input.value[at])) seen++; at++ }
  input.setSelectionRange(at, at)
}

function problem(digits: string, pattern?: string, min?: number | string, max?: number | string) {
  if (!digits) return ''
  if (pattern && !new RegExp('^(?:' + pattern + ')$').test(digits)) return '금액 형식을 확인해 주세요.'
  if (min !== undefined && min !== '' && BigInt(digits) < BigInt(String(min))) return `${withCommas(String(min))}원 이상으로 입력해 주세요.`
  if (max !== undefined && max !== '' && BigInt(digits) > BigInt(String(max))) return `${withCommas(String(max))}원 이하로 입력해 주세요.`
  return ''
}

export default function MoneyInput({ value, defaultValue, onChange, name, pattern, min, max, maxLength, ...rest }: Props) {
  const controlled = value !== undefined
  const [own, setOwn] = useState(() => onlyDigits(String(defaultValue ?? '')))
  const digits = controlled ? String(value ?? '') : own
  const ref = useRef<HTMLInputElement>(null)
  const caret = useRef<number | null>(null)

  // Keep the caret after the same digit it followed before commas were added or removed.
  useLayoutEffect(() => {
    const input = ref.current
    if (!input || caret.current === null || document.activeElement !== input) return
    placeCaret(input, caret.current)
    caret.current = null
  })

  useEffect(() => { ref.current?.setCustomValidity(problem(onlyDigits(digits), pattern, min, max)) }, [digits, pattern, min, max])

  // form.reset() puts the shown text back but not our state; follow it.
  useEffect(() => {
    const form = ref.current?.form
    if (controlled || !form) return
    const reset = () => setOwn(onlyDigits(String(defaultValue ?? '')))
    form.addEventListener('reset', reset)
    return () => form.removeEventListener('reset', reset)
  }, [controlled, defaultValue])

  function change(event: ChangeEvent<HTMLInputElement>) {
    const input = event.target
    const typed = input.value
    let next = onlyDigits(typed)
    let before = onlyDigits(typed.slice(0, input.selectionStart ?? typed.length)).length
    // Deleting a comma removes the digit next to it, as people expect.
    const kind = (event.nativeEvent as InputEvent).inputType
    if (next === digits && kind === 'deleteContentBackward' && before > 0) { next = next.slice(0, before - 1) + next.slice(before); before-- }
    else if (next === digits && kind === 'deleteContentForward') next = next.slice(0, before) + next.slice(before + 1)
    next = next.slice(0, maxLength && maxLength > 0 ? maxLength : undefined)
    if (next === digits) {
      // Nothing changes, so React won't re-render: put the text and caret back here.
      input.value = withCommas(next)
      placeCaret(input, before)
      return
    }
    caret.current = before
    if (!controlled) setOwn(next)
    onChange?.({ ...event, target: { value: next, name: input.name }, currentTarget: { value: next, name: input.name } } as unknown as ChangeEvent<HTMLInputElement>)
  }

  return <>
    <input {...rest} ref={ref} type="text" inputMode="numeric" autoComplete="off" value={withCommas(digits)} onChange={change} />
    {name && <input type="hidden" name={name} value={digits} disabled={rest.disabled} />}
  </>
}
