import { describe, it, expect } from 'vitest'
import {
  APPEND_ONLY_TABLES, appendOnlyGrantProblem,
} from '@/lib/backup/append-only-grants'

describe('appendOnlyGrantProblem', () => {
  it('accepts exactly INSERT and SELECT, in any order', () => {
    expect(appendOnlyGrantProblem('revision', ['INSERT', 'SELECT'])).toBeNull()
    expect(appendOnlyGrantProblem('revision', ['SELECT', 'INSERT'])).toBeNull()
    expect(appendOnlyGrantProblem('revision', ['SELECT', 'INSERT', 'SELECT'])).toBeNull()
  })

  it('rejects a re-granted UPDATE, naming the table and the runbook', () => {
    const problem = appendOnlyGrantProblem('contact_access', ['INSERT', 'SELECT', 'UPDATE'])
    expect(problem).toMatch(/contact_access/)
    expect(problem).toMatch(/UPDATE/)
    expect(problem).toMatch(/restore-drill\.md/)
  })

  // The reason this function compares the exact set instead of asserting
  // "UPDATE is absent": a not-contains check passes an empty list.
  it('rejects an empty grant list rather than passing it vacuously', () => {
    const problem = appendOnlyGrantProblem('contact_access', [])
    expect(problem).toMatch(/NO grants/)
    expect(problem).not.toBeNull()
  })

  it('rejects a DELETE grant too, not only UPDATE', () => {
    expect(appendOnlyGrantProblem('revision', ['DELETE', 'INSERT', 'SELECT'])).toMatch(/DELETE/)
  })

  it('covers all three append-only tables', () => {
    expect([...APPEND_ONLY_TABLES]).toEqual(['revision', 'contact_access', 'consent'])
  })
})
