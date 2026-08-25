'use client'

import { useId, useRef, useState, type ChangeEvent } from 'react'
import { formatDateFields, parseFreeDate, pickerTextFor } from '@/lib/domain/date-display'
import styles from './DateField.module.css'

type DateFieldProps = {
  name: string
  label: string
  defaultText?: string
  hint: string
  /** Example text shown in an empty field — per-fact-type copy (turn 12a),
   *  e.g. "about 1931" for a birth date. Undefined leaves the input with no
   *  placeholder, same as before this prop existed. */
  placeholder?: string
}

// Capture-first: never blocks or rejects input. Unrecognized text is still a
// valid save (verbatim), so the preview only ever informs, it never errors.
function previewFor(text: string): string {
  const trimmed = text.trim()
  if (trimmed === '') return ''
  const parsed = parseFreeDate(trimmed)
  if (!parsed) return 'Saved as written'
  return `Will save as: ${formatDateFields({ ...parsed, dateText: null })}`
}

// Uncontrolled input (defaultText, not value) so this behaves like a plain
// form field inside a server-action <form> — the shadow `text` state exists
// only to drive the live preview line, not to control the input itself.
export function DateField({ name, label, defaultText, hint, placeholder }: DateFieldProps) {
  const id = useId()
  const pickerId = useId()
  const textRef = useRef<HTMLInputElement>(null)
  const [text, setText] = useState(defaultText ?? '')
  const preview = previewFor(text)

  // The picker only ever fills the text field; it never clears it. A blank
  // picker value (mount, or the user clearing the native control) means "no
  // exact date chosen" — not "erase what I typed" — so it's a no-op here.
  function handlePickerChange(e: ChangeEvent<HTMLInputElement>) {
    const pickedText = pickerTextFor(e.target.value)
    if (pickedText === null) return
    const input = textRef.current
    if (!input) return
    // React 19 installs its own setter on the DOM node's `value` property
    // (to track controlled-input changes) the moment an <input> mounts.
    // Writing `input.value = text` goes through THAT setter, which updates
    // React's internal "last known value" tracker synchronously — so by the
    // time our dispatched `input` event reaches React's listener, the
    // tracker already matches the DOM and React concludes nothing changed,
    // and skips calling onChange. Writing through the prototype's setter
    // bypasses React's patched one, so the DOM changes but the tracker
    // doesn't — then the dispatched event reads as a real change and
    // onChange (and therefore the preview) fires normally.
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    nativeSetter?.call(input, pickedText)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }

  return (
    <div className={styles.field}>
      <label htmlFor={id} className={styles.label}>
        {label}
      </label>
      <div className={styles.row}>
        <input
          ref={textRef}
          id={id}
          name={name}
          type="text"
          defaultValue={defaultText}
          onChange={(e) => setText(e.target.value)}
          autoComplete="off"
          placeholder={placeholder}
          className={styles.input}
        />
        <input
          id={pickerId}
          aria-label="pick a date"
          title="pick a date"
          type="date"
          onChange={handlePickerChange}
          className={styles.picker}
        />
      </div>
      <p className={styles.hint}>{hint}</p>
      <p className={styles.preview} aria-live="polite">
        {preview}
      </p>
    </div>
  )
}
