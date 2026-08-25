import type { ComponentPropsWithoutRef, ReactNode } from 'react'
import styles from './Button.module.css'

type ButtonProps = {
  variant: 'primary' | 'quiet' | 'danger'
  type: 'submit' | 'button'
  /**
   * Which of the three control tiers this button renders as: `submit` (48px,
   * the button that submits a form — centred, often full width), `inline`
   * (40px, a card's action row — Add child, New link, Cancel) or `row` (32px,
   * inside a table row or banner — Make preferred, Show email, Undo, Sign
   * out). Defaults to `submit`. Never use `row` for a screen's primary next
   * step.
   */
  size?: 'submit' | 'inline' | 'row'
  children: ReactNode
} & Omit<ComponentPropsWithoutRef<'button'>, 'type' | 'children'>

// Every control in this app carries a text label — no icon-only buttons —
// so `children` here is always the visible label. Three variants only:
// primary (the one real action on a screen), quiet (secondary/back/cancel),
// danger (destructive, rare, filled so it reads as consequential rather
// than a plain link).
export function Button({ variant, type, size = 'submit', children, className, ...rest }: ButtonProps) {
  const classes = [styles.button, styles[variant], styles[size], className].filter(Boolean).join(' ')
  return (
    <button type={type} className={classes} {...rest}>
      {children}
    </button>
  )
}
