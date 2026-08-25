export type DateFieldsLike = {
  dateQualifier: 'EXACT' | 'ABOUT' | 'BEFORE' | 'AFTER' | 'BETWEEN' | 'UNKNOWN'
  datePrecision: 'DAY' | 'MONTH' | 'YEAR'
  dateStart: string | null
  dateEnd: string | null
  dateText: string | null
}

type ParsedDate = Omit<DateFieldsLike, 'dateText'>

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MONTH_FULL_NAMES = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
]

// Forgiving lookup: 3-letter abbreviation or full name (case folded), 1-indexed month number.
const MONTH_LOOKUP: Record<string, number> = {}
MONTH_NAMES.forEach((abbr, i) => {
  MONTH_LOOKUP[abbr.toLowerCase()] = i + 1
  MONTH_LOOKUP[MONTH_FULL_NAMES[i]] = i + 1
})

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function part(iso: string, precision: DateFieldsLike['datePrecision']): string {
  const [y, m, d] = iso.split('-').map(Number)
  if (precision === 'YEAR') return String(y)
  if (precision === 'MONTH') return `${MONTH_NAMES[m - 1]} ${y}`
  return `${d} ${MONTH_NAMES[m - 1]} ${y}`
}

function wordPrefix(q: DateFieldsLike['dateQualifier']): string {
  switch (q) {
    case 'ABOUT': return 'abt. '
    case 'BEFORE': return 'bef. '
    case 'AFTER': return 'aft. '
    case 'BETWEEN': return 'bet. '
    default: return ''
  }
}

export function formatDateFields(f: DateFieldsLike): string {
  if (f.dateQualifier === 'UNKNOWN' || f.dateStart === null) {
    return f.dateText ?? ''
  }
  const start = part(f.dateStart, f.datePrecision)
  switch (f.dateQualifier) {
    case 'EXACT':
      return start
    case 'ABOUT':
    case 'BEFORE':
    case 'AFTER':
      return `${wordPrefix(f.dateQualifier)}${start}`
    case 'BETWEEN': {
      if (f.dateEnd === null) return `aft. ${start}`
      return `bet. ${start}–${part(f.dateEnd, f.datePrecision)}`
    }
  }
}

function yearOf(f: DateFieldsLike | null): string | null {
  if (f === null || f.dateStart === null) return null
  return f.dateStart.slice(0, 4)
}

export function formatLifespan(birth: DateFieldsLike | null, death: DateFieldsLike | null): string {
  const birthYear = yearOf(birth)
  const deathYear = yearOf(death)
  if (birthYear !== null && deathYear !== null) {
    return `${wordPrefix((birth as DateFieldsLike).dateQualifier)}${birthYear}–${deathYear}`
  }
  if (birthYear !== null) return `b. ${birthYear}`
  if (deathYear !== null) return `d. ${deathYear}`
  return ''
}

function isValidDate(y: number, mo: number, d: number): boolean {
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false
  const dt = new Date(Date.UTC(y, mo - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d
}

function monthNumber(raw: string): number | null {
  const key = raw.toLowerCase().replace(/\.$/, '')
  return MONTH_LOOKUP[key] ?? null
}

const RE_BETWEEN = /^(?:bet\.?|between)\s+(\d{4})\s*(?:and|–|-)\s*(\d{4})$/i
const RE_ABOUT = /^(?:abt\.?|about|circa|c\.)\s+(\d{4})$/i
const RE_BEFORE = /^(?:bef\.?|before)\s+(\d{4})$/i
const RE_AFTER = /^(?:aft\.?|after)\s+(\d{4})$/i
const RE_ISO_DAY = /^(\d{4})-(\d{1,2})-(\d{1,2})$/
const RE_US_DAY = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/
const RE_DAY_MONTHNAME_YEAR = /^(\d{1,2})\s+([a-zA-Z.]+)\s+(\d{4})$/
const RE_MONTHNAME_YEAR = /^([a-zA-Z.]+)\s+(\d{4})$/
const RE_MM_YYYY = /^(\d{1,2})\/(\d{4})$/
const RE_YEAR = /^(\d{4})$/

// Capture-first date pipeline (brief §2.1): parseFreeDate never throws, and
// neither does this — an empty string and an unparseable string both resolve
// to a valid, savable result (UNKNOWN + null/verbatim text) rather than an
// error. Callers decide what "empty" means for their action (createPerson
// skips the event entirely; addEvent/updateEvent still save it as UNKNOWN).
export function dateFieldsFor(text: string): DateFieldsLike {
  if (text.trim() === '') {
    return { dateQualifier: 'UNKNOWN', datePrecision: 'DAY', dateStart: null, dateEnd: null, dateText: null }
  }
  const parsed = parseFreeDate(text)
  if (parsed) return { ...parsed, dateText: text }
  return { dateQualifier: 'UNKNOWN', datePrecision: 'DAY', dateStart: null, dateEnd: null, dateText: text }
}

const RE_ISO_DAY_STRICT = /^(\d{4})-(\d{2})-(\d{2})$/

// Inverse of parseFreeDate's exact-day branch: emits the spelled-month form
// ("6 Jun 1989") rather than a numeric slash date, because numeric day/month
// order is locale-ambiguous and this text must round-trip through the same
// free-text parser users type into by hand. Empty in, empty out — the picker
// leaves the text field untouched rather than writing a bogus date.
export function toFreeDateText(iso: string): string {
  if (iso.trim() === '') return ''
  const m = iso.match(RE_ISO_DAY_STRICT)
  if (!m) return ''
  const [, y, mo, d] = m
  if (!isValidDate(Number(y), Number(mo), Number(d))) return ''
  return part(iso, 'DAY')
}

// Pure decision extracted from DateField's picker handler so the "should we
// write, and what" logic is unit-testable without a DOM: null means leave
// the text field alone (empty picker, or a picker value that somehow didn't
// resolve to real text), anything else is the text to write.
export function pickerTextFor(iso: string): string | null {
  if (iso === '') return null
  const text = toFreeDateText(iso)
  if (text === '') return null
  return text
}

/**
 * Forgiving parser for free-text genealogy dates. Never throws — an unrecognized
 * or malformed input is a SUCCESS path that returns null, and callers store
 * UNKNOWN + the verbatim text rather than blocking the save.
 */
export function parseFreeDate(text: string): ParsedDate | null {
  if (typeof text !== 'string') return null
  const t = text.trim()
  if (t === '') return null

  let m = t.match(RE_BETWEEN)
  if (m) {
    // User intent for reversed bounds ("between 1874 and 1870") is the range
    // 1870-1874, not a start-after-end date; swap rather than reject since
    // dateText preserves what they actually typed.
    const [yearA, yearB] = [m[1], m[2]].sort()
    return {
      dateQualifier: 'BETWEEN', datePrecision: 'YEAR',
      dateStart: `${yearA}-01-01`, dateEnd: `${yearB}-12-31`,
    }
  }

  m = t.match(RE_ABOUT)
  if (m) {
    return { dateQualifier: 'ABOUT', datePrecision: 'YEAR', dateStart: `${m[1]}-01-01`, dateEnd: null }
  }

  m = t.match(RE_BEFORE)
  if (m) {
    return { dateQualifier: 'BEFORE', datePrecision: 'YEAR', dateStart: `${m[1]}-01-01`, dateEnd: null }
  }

  m = t.match(RE_AFTER)
  if (m) {
    return { dateQualifier: 'AFTER', datePrecision: 'YEAR', dateStart: `${m[1]}-01-01`, dateEnd: null }
  }

  m = t.match(RE_ISO_DAY)
  if (m) {
    const [, y, mo, d] = m
    if (!isValidDate(Number(y), Number(mo), Number(d))) return null
    return { dateQualifier: 'EXACT', datePrecision: 'DAY', dateStart: `${y}-${pad2(Number(mo))}-${pad2(Number(d))}`, dateEnd: null }
  }

  m = t.match(RE_US_DAY)
  if (m) {
    const [, mo, d, y] = m
    if (!isValidDate(Number(y), Number(mo), Number(d))) return null
    return { dateQualifier: 'EXACT', datePrecision: 'DAY', dateStart: `${y}-${pad2(Number(mo))}-${pad2(Number(d))}`, dateEnd: null }
  }

  m = t.match(RE_DAY_MONTHNAME_YEAR)
  if (m) {
    const [, d, monName, y] = m
    const mo = monthNumber(monName)
    if (mo === null || !isValidDate(Number(y), mo, Number(d))) return null
    return { dateQualifier: 'EXACT', datePrecision: 'DAY', dateStart: `${y}-${pad2(mo)}-${pad2(Number(d))}`, dateEnd: null }
  }

  m = t.match(RE_MONTHNAME_YEAR)
  if (m) {
    const [, monName, y] = m
    const mo = monthNumber(monName)
    if (mo === null) return null
    return { dateQualifier: 'EXACT', datePrecision: 'MONTH', dateStart: `${y}-${pad2(mo)}-01`, dateEnd: null }
  }

  m = t.match(RE_MM_YYYY)
  if (m) {
    const [, mo, y] = m
    const moNum = Number(mo)
    if (moNum < 1 || moNum > 12) return null
    return { dateQualifier: 'EXACT', datePrecision: 'MONTH', dateStart: `${y}-${pad2(moNum)}-01`, dateEnd: null }
  }

  m = t.match(RE_YEAR)
  if (m) {
    return { dateQualifier: 'EXACT', datePrecision: 'YEAR', dateStart: `${m[1]}-01-01`, dateEnd: null }
  }

  return null
}
