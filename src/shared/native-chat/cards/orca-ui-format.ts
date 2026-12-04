// The A2UI basic catalog's formatting and validation functions, without any agent code.

const MAX_REGEX_INPUT = 2000

// The A2UI regex dialect bars backreferences, lookbehind, named groups and \p{…}; nested
// quantifiers are refused too, since one could hang the chat on a crafted value.
const UNSAFE_REGEX =
  /\\[1-9]|\\k<|\(\?<[=!]|\(\?<[A-Za-z]|\\[pP]\{|\)[*+?{][^)]*\)[*+{]|[*+]\)[*+{]/

export function orcaUiRegexTest(pattern: string, value: string): boolean | null {
  if (pattern.length > 256 || UNSAFE_REGEX.test(pattern)) {
    return null
  }
  try {
    return new RegExp(pattern, 'u').test(value.slice(0, MAX_REGEX_INPUT))
  } catch {
    return null
  }
}

export const ORCA_UI_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function formatOrcaUiNumber(
  value: number | null,
  decimals: number | null,
  grouping: boolean
): string {
  if (value === null) {
    return ''
  }
  const digits = decimals === null ? undefined : Math.max(0, Math.min(20, Math.trunc(decimals)))
  return new Intl.NumberFormat(undefined, {
    useGrouping: grouping,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits ?? 2
  }).format(value)
}

export function formatOrcaUiCurrency(
  value: number | null,
  currency: string,
  decimals: number | null,
  grouping: boolean
): string {
  if (value === null) {
    return ''
  }
  const digits = decimals === null ? undefined : Math.max(0, Math.min(20, Math.trunc(decimals)))
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: currency.toUpperCase(),
      useGrouping: grouping,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits
    }).format(value)
  } catch {
    return `${formatOrcaUiNumber(value, decimals, grouping)} ${currency}`
  }
}

function toDate(value: unknown): Date | null {
  if (typeof value === 'number' || typeof value === 'string') {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? null : date
  }
  return null
}

const DATE_TOKEN = /'[^']*'|y{1,4}|M{1,4}|d{1,2}|E{1,4}|h{1,2}|H{1,2}|m{1,2}|s{1,2}|a/g

/** Unicode TR35 date patterns (the tokens the A2UI basic catalog documents). */
export function formatOrcaUiDate(value: unknown, pattern: string): string {
  const date = toDate(value)
  if (!date) {
    return typeof value === 'string' ? value : ''
  }
  const pad = (n: number, width: number): string => String(n).padStart(width, '0')
  const part = (options: Intl.DateTimeFormatOptions): string =>
    new Intl.DateTimeFormat(undefined, options).format(date)
  return pattern.replace(DATE_TOKEN, (token) => {
    if (token.startsWith("'")) {
      return token.length === 2 ? "'" : token.slice(1, -1)
    }
    const hours = date.getHours()
    switch (token[0]) {
      case 'y':
        return token.length === 2 ? pad(date.getFullYear() % 100, 2) : String(date.getFullYear())
      case 'M':
        return token.length >= 4
          ? part({ month: 'long' })
          : token.length === 3
            ? part({ month: 'short' })
            : pad(date.getMonth() + 1, token.length)
      case 'd':
        return pad(date.getDate(), token.length)
      case 'E':
        return part({ weekday: token.length >= 4 ? 'long' : 'short' })
      case 'h':
        return pad(hours % 12 === 0 ? 12 : hours % 12, token.length)
      case 'H':
        return pad(hours, token.length)
      case 'm':
        return pad(date.getMinutes(), token.length)
      case 's':
        return pad(date.getSeconds(), token.length)
      default:
        return hours < 12 ? 'AM' : 'PM'
    }
  })
}
