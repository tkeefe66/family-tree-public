import { cloneElement, isValidElement, useId, type ReactNode } from 'react'
import styles from './Field.module.css'

type FieldProps = {
  label: string
  error?: string
  /** Guidance shown under the control, and announced with it. DateField has
   *  carried one since it shipped; this is the same idea for a plain field. */
  hint?: string
  children: ReactNode
}

type ControlProps = {
  id?: string
  'aria-invalid'?: boolean
  'aria-describedby'?: string
}

// Explicit id/htmlFor + aria-invalid/aria-describedby, the same pattern
// DateField uses — not implicit label-wrapping, which silently stops
// working the moment a child input carries its own aria-label. `children`
// is expected to be exactly one input/select/textarea element; if a caller
// passes something else (plain text, a fragment) it renders as-is, just
// without the wiring.
export function Field({ label, error, hint, children }: FieldProps) {
  const inputId = useId()
  const errorId = useId()
  const hintId = useId()

  const control = isValidElement<ControlProps>(children)
    ? cloneElement(children, {
        id: inputId,
        'aria-invalid': error ? true : undefined,
        // Both, when both are present: a hint the reader cannot hear is not a
        // hint, and an error must not silence it.
        'aria-describedby': [error ? errorId : null, hint ? hintId : null]
          .filter(Boolean).join(' ') || undefined,
      })
    : children

  return (
    <div className={styles.field}>
      <label htmlFor={inputId} className={styles.label}>
        {label}
      </label>
      {control}
      {hint && (
        <p id={hintId} className={styles.hint}>
          {hint}
        </p>
      )}
      {error && (
        <span id={errorId} className={styles.error} role="alert">
          {error}
        </span>
      )}
    </div>
  )
}
