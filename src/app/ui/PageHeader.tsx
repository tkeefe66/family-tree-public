import Link from 'next/link'
import styles from './PageHeader.module.css'

type PageHeaderProps = {
  title: string
  back?: string
}

// The hand-drawn underline is this app's one recurring signature mark — a
// single ink stroke under every page title, quiet everywhere else.
export function PageHeader({ title, back }: PageHeaderProps) {
  return (
    <div className={styles.header}>
      {back && (
        <Link href={back} className={styles.back}>
          ← Back
        </Link>
      )}
      <h1 className={styles.title}>{title}</h1>
      <svg className={styles.flourish} viewBox="0 0 160 12" aria-hidden="true" focusable="false">
        <path d="M2 8 C 30 2, 50 10, 80 6 C 110 2, 130 9, 158 5" />
      </svg>
    </div>
  )
}
