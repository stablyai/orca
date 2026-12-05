// The A2UI basic catalog's formatting and validation functions, without any agent code.

const MAX_REGEX_INPUT = 256
const MAX_VARIABLE_QUANTIFIERS = 2
const MAX_REPEAT_COUNT = 1000

/**
 * Whether an agent's pattern is safe to run on the UI thread. JS regexes backtrack, so only a
 * subset that can't blow up passes: no backreferences, lookbehind, named groups or \p{…} (barred by
 * the A2UI dialect too), no quantifier (exact counts too) on a group holding a quantifier or
 * alternation, counts of at most 1000, and at most two variable quantifiers. Quantifiers never
 * nest, so even a group that matches empty repeats at most 1000 times per position, and with inputs
 * capped at 256 characters the work stays a small polynomial in the input.
 */
export function isOrcaUiRegexSafe(pattern: string): boolean {
  if (pattern.length > 256 || /\\[1-9]|\\k<|\(\?<|\\[pP]\{/.test(pattern)) {
    return false
  }
  const groups: { risky: boolean }[] = []
  let variable = 0
  let index = 0
  const markRisky = (): void => {
    for (const group of groups) {
      group.risky = true
    }
  }
  while (index < pattern.length) {
    const char = pattern[index]
    let closedGroup: boolean | null = null
    if (char === '\\') {
      index += 2
    } else if (char === '[') {
      index += 1
      while (index < pattern.length && pattern[index] !== ']') {
        index += pattern[index] === '\\' ? 2 : 1
      }
      index += 1
    } else if (char === '(') {
      groups.push({ risky: false })
      // (?: and lookaheads open a group like any other; the ? isn't a quantifier.
      index += pattern[index + 1] === '?' ? 3 : 1
      continue
    } else if (char === ')') {
      closedGroup = groups.pop()?.risky ?? false
      index += 1
    } else if (char === '|') {
      markRisky()
      index += 1
      continue
    } else {
      index += 1
    }
    const quantifier = /^(?:[*+?]|\{(\d+)(,(\d*))?\})/.exec(pattern.slice(index))
    if (quantifier) {
      const exact = quantifier[1] !== undefined && quantifier[2] === undefined
      const counts = [quantifier[1], quantifier[3]].filter((count) => count)
      if (closedGroup === true || counts.some((count) => Number(count) > MAX_REPEAT_COUNT)) {
        return false
      }
      // Any repetition makes its enclosing groups unsafe to repeat: nested counts multiply.
      markRisky()
      if (!exact) {
        variable += 1
      }
      index += quantifier[0].length
      if (pattern[index] === '?') {
        index += 1
      }
    }
    if (variable > MAX_VARIABLE_QUANTIFIERS) {
      return false
    }
  }
  return true
}

/** The check's answer, or null for a pattern Orca won't run (the card's own check then passes).
 *  A value over the input cap fails without being matched: a prefix could pass a check the whole fails. */
export function orcaUiRegexTest(pattern: string, value: string): boolean | null {
  if (!isOrcaUiRegexSafe(pattern)) {
    return null
  }
  if (
    value.length > MAX_REGEX_INPUT &&
    (value.length > MAX_REGEX_INPUT * 2 || Array.from(value).length > MAX_REGEX_INPUT)
  ) {
    return false
  }
  try {
    return new RegExp(pattern, 'u').test(value)
  } catch {
    return null
  }
}

export const ORCA_UI_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Formatters are costly to build and a chart formats every value on each draw: one per option set.
const formatters = new Map<string, Intl.NumberFormat>()

function numberFormat(key: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  let format = formatters.get(key)
  if (!format) {
    format = new Intl.NumberFormat(undefined, options)
    if (formatters.size > 64) {
      formatters.clear()
    }
    formatters.set(key, format)
  }
  return format
}

export function formatOrcaUiNumber(
  value: number | null,
  decimals: number | null,
  grouping: boolean
): string {
  if (value === null) {
    return ''
  }
  const digits = decimals === null ? undefined : Math.max(0, Math.min(20, Math.trunc(decimals)))
  return numberFormat(`n:${grouping}:${digits}`, {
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
    return numberFormat(`c:${currency}:${grouping}:${digits}`, {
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
