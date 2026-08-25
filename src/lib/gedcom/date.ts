export type DateFields = {
  dateQualifier: 'EXACT' | 'ABOUT' | 'BEFORE' | 'AFTER' | 'BETWEEN' | 'UNKNOWN'
  datePrecision: 'DAY' | 'MONTH' | 'YEAR'
  dateStart: string | null
  dateEnd: string | null
  dateText: string | null
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']

function part(iso: string, precision: DateFields['datePrecision']): string {
  const [y, m, d] = iso.split('-').map(Number)
  if (precision === 'YEAR') return String(y)
  if (precision === 'MONTH') return `${MONTHS[m - 1]} ${y}`
  return `${d} ${MONTHS[m - 1]} ${y}`
}

export function renderGedcomDate(f: DateFields): string | null {
  if (f.dateQualifier === 'UNKNOWN' || f.dateStart === null) {
    // GEDCOM 5.5.1 DATE_PHRASE {Size=1:35} limit; sanitization is export-only,
    // DB's date_text remains verbatim source of truth
    const phrase = f.dateText
      ?.replace(/\(/g, '[')
      .replace(/\)/g, ']')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 35)
    return phrase ? `(${phrase})` : null
  }
  const start = part(f.dateStart, f.datePrecision)
  switch (f.dateQualifier) {
    case 'EXACT': return start
    case 'ABOUT': return `ABT ${start}`
    case 'BEFORE': return `BEF ${start}`
    case 'AFTER': return `AFT ${start}`
    case 'BETWEEN': {
      if (f.dateEnd === null) return `AFT ${start}`
      return `BET ${start} AND ${part(f.dateEnd, f.datePrecision)}`
    }
  }
}
