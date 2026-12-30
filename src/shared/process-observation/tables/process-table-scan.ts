/** Zero-allocation single-pass ASCII/Unicode whitespace and column scanners for `ps` and `/proc` snapshots. */
import { isWhitespaceCode } from '../../text/whitespace-code'

export class ScanCursor {
  p: number
  ttyStart: number
  ttyEnd: number
  startStart: number
  startEnd: number
  cmdStart: number

  constructor() {
    this.p = 0
    this.ttyStart = 0
    this.ttyEnd = 0
    this.startStart = 0
    this.startEnd = 0
    this.cmdStart = 0
  }
}

export function skipWhitespace(s: string, start: number, end: number): number {
  let i = start | 0
  const limit = end | 0
  while (i < limit) {
    const c = s.charCodeAt(i)
    if (c === 0x20) {
      i++
      continue
    }
    if ((c > 0x20 && c < 0xa0) || !isWhitespaceCode(c)) {
      break
    }
    i++
  }
  return i | 0
}

export function trimEndWhitespace(s: string, start: number, end: number): number {
  const min = start | 0
  let i = end | 0
  while (i > min) {
    const c = s.charCodeAt(i - 1)
    if ((c > 0x20 && c < 0xa0) || !isWhitespaceCode(c)) {
      break
    }
    i--
  }
  return i | 0
}

export function scanNonWhitespace(s: string, start: number, end: number): number {
  let i = start | 0
  const limit = end | 0
  while (i < limit) {
    const c = s.charCodeAt(i)
    if (c > 0x20 && c < 0xa0) {
      i++
      continue
    }
    if (c === 0x20 || isWhitespaceCode(c)) {
      break
    }
    i++
  }
  return i | 0
}

/** Pre-scan once per stdout via native SIMD `includes` so per-row dot-terminator checks are O(1) when absent. */
export function lineTerminatorMask(s: string): number {
  let mask = 0
  if (s.includes('\r')) {
    mask |= 1
  }
  if (s.includes('\u2028') || s.includes('\u2029')) {
    mask |= 2
  }
  return mask
}

/** Bounded O(end - start) scan for characters JS non-dotAll `.` cannot match (`\r`, `\u2028`, `\u2029`). */
export function hasMaskedLineTerminator(
  s: string,
  start: number,
  end: number,
  mask: number
): boolean {
  if ((mask & 2) === 0) {
    for (let i = start; i < end; i++) {
      if (s.charCodeAt(i) === 0x0d) {
        return true
      }
    }
    return false
  }
  for (let i = start; i < end; i++) {
    const c = s.charCodeAt(i)
    if (c === 0x0d || c === 0x2028 || c === 0x2029) {
      return true
    }
  }
  return false
}

function isPrintableAsciiNonWs(c: number): boolean {
  return c > 0x20 && c < 0xa0
}

function isAsciiDigits(s: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    const d = s.charCodeAt(i) - 0x30
    if (d < 0 || d > 9) {
      return false
    }
  }
  return end > start
}

/** Single-pass unsigned column reader: parses `/^\d+/` at `cur.p`, verifies token boundary, skips trailing whitespace. */
export function readUnsignedCol(s: string, end: number, cur: ScanCursor): number {
  let i = cur.p | 0
  const limit = end | 0
  const start = i
  let value = 0
  while (i < limit) {
    const d = s.charCodeAt(i) - 0x30
    if (d < 0 || d > 9) {
      break
    }
    value = value * 10 + d
    i++
  }
  const digits = i - start
  if (digits === 0) {
    return Number.NaN
  }
  if (i < limit) {
    const sep = s.charCodeAt(i)
    if (sep === 0x20) {
      i++
      while (i < limit && s.charCodeAt(i) === 0x20) {
        i++
      }
      if (i < limit) {
        const next = s.charCodeAt(i)
        if ((next <= 0x20 || next >= 0xa0) && isWhitespaceCode(next)) {
          i = skipWhitespace(s, i + 1, limit)
        }
      }
    } else if (isPrintableAsciiNonWs(sep) || !isWhitespaceCode(sep)) {
      return Number.NaN
    } else {
      i = skipWhitespace(s, i + 1, limit)
    }
  }
  cur.p = i | 0
  return digits <= 15 ? value : Number(s.slice(start, start + digits))
}

/** Single-pass signed column reader: parses `/^-?\d+/` at `cur.p`, verifies token boundary, skips trailing whitespace. */
export function readSignedCol(s: string, end: number, cur: ScanCursor): number {
  const start = cur.p | 0
  const limit = end | 0
  if (start >= limit) {
    return Number.NaN
  }
  if (s.charCodeAt(start) === 0x2d) {
    cur.p = (start + 1) | 0
    const u = readUnsignedCol(s, limit, cur)
    if (Number.isNaN(u)) {
      cur.p = start
      return Number.NaN
    }
    return -u
  }
  return readUnsignedCol(s, limit, cur)
}

/** Zero-loop fast matcher for C-locale 24-char `ps lstart` (`WWW MMM [ ]D HH:MM:SS YYYY `). */
function matchLstartFast24(s: string, p: number, end: number): number {
  if (
    p + 24 >= end ||
    s.charCodeAt(p + 13) !== 0x3a ||
    s.charCodeAt(p + 16) !== 0x3a ||
    s.charCodeAt(p + 24) !== 0x20 ||
    s.charCodeAt(p + 3) !== 0x20 ||
    s.charCodeAt(p + 7) !== 0x20 ||
    s.charCodeAt(p + 10) !== 0x20 ||
    s.charCodeAt(p + 19) !== 0x20
  ) {
    return -1
  }
  const c8 = s.charCodeAt(p + 8)
  if (
    (s.charCodeAt(p + 9) - 0x30) >>> 0 > 9 ||
    (c8 !== 0x20 && (c8 - 0x30) >>> 0 > 9) ||
    (s.charCodeAt(p + 20) - 0x30) >>> 0 > 9 ||
    (s.charCodeAt(p + 21) - 0x30) >>> 0 > 9 ||
    (s.charCodeAt(p + 22) - 0x30) >>> 0 > 9 ||
    (s.charCodeAt(p + 23) - 0x30) >>> 0 > 9 ||
    (s.charCodeAt(p + 11) - 0x30) >>> 0 > 9 ||
    (s.charCodeAt(p + 12) - 0x30) >>> 0 > 9 ||
    (s.charCodeAt(p + 14) - 0x30) >>> 0 > 9 ||
    (s.charCodeAt(p + 15) - 0x30) >>> 0 > 9 ||
    (s.charCodeAt(p + 17) - 0x30) >>> 0 > 9 ||
    (s.charCodeAt(p + 18) - 0x30) >>> 0 > 9
  ) {
    return -1
  }
  const c0 = s.charCodeAt(p)
  const c1 = s.charCodeAt(p + 1)
  const c2 = s.charCodeAt(p + 2)
  const c4 = s.charCodeAt(p + 4)
  const c5 = s.charCodeAt(p + 5)
  const c6 = s.charCodeAt(p + 6)
  if (
    c0 <= 0x20 ||
    c0 >= 0xa0 ||
    c1 <= 0x20 ||
    c1 >= 0xa0 ||
    c2 <= 0x20 ||
    c2 >= 0xa0 ||
    c4 <= 0x20 ||
    c4 >= 0xa0 ||
    c5 <= 0x20 ||
    c5 >= 0xa0 ||
    c6 <= 0x20 ||
    c6 >= 0xa0
  ) {
    return -1
  }
  return p + 24
}

/** General fallback matcher for `\S+\s+\S+\s+\d{1,2}\s+\S+\s+\d{4}` when `lstart` isn't 24-char C-locale. */
function matchLstartSlow(s: string, start: number, end: number): number {
  const wEnd = scanNonWhitespace(s, start, end)
  const mStart = skipWhitespace(s, wEnd, end)
  if (wEnd === start || mStart === wEnd || mStart >= end) {
    return -1
  }
  const mEnd = scanNonWhitespace(s, mStart, end)
  const dStart = skipWhitespace(s, mEnd, end)
  if (dStart === mEnd || dStart >= end) {
    return -1
  }
  const dEnd = scanNonWhitespace(s, dStart, end)
  const dLen = dEnd - dStart
  if ((dLen !== 1 && dLen !== 2) || !isAsciiDigits(s, dStart, dEnd)) {
    return -1
  }
  const tStart = skipWhitespace(s, dEnd, end)
  if (tStart === dEnd || tStart >= end) {
    return -1
  }
  const tEnd = scanNonWhitespace(s, tStart, end)
  const yStart = skipWhitespace(s, tEnd, end)
  if (yStart === tEnd || yStart >= end) {
    return -1
  }
  const yEnd = scanNonWhitespace(s, yStart, end)
  return yEnd - yStart === 4 && isAsciiDigits(s, yStart, yEnd) ? yEnd : -1
}

/** Scan tail after `stat` (`(?:\s+(\S+)\s+(\d+))?\s+(.+)$` + macOS `lstart` when `tryMacLstart`) into `cur`.
 * Returns: `0` = no match, `1` = command only (`cur.cmdStart..end`), `2` = tty + startTime + command. */
export function scanTailAfterStat(
  s: string,
  statEnd: number,
  end: number,
  termMask: number,
  tryMacLstart: boolean,
  cur: ScanCursor
): 0 | 1 | 2 {
  const t6Start = skipWhitespace(s, statEnd, end)
  if (t6Start <= statEnd || t6Start >= end) {
    return 0
  }
  const t6End = scanNonWhitespace(s, t6Start, end)
  const t7Start = skipWhitespace(s, t6End, end)

  // Minimum `\S+\s+\S+\s+\d{1,2}\s+\S+\s+\d{4}\s+.+` span is 14 chars (`a b 1 c 2026 x`).
  if (tryMacLstart && t7Start > t6End && end - t7Start >= 14) {
    const lstartEnd = matchLstartFast24(s, t7Start, end)
    const resolvedEnd = lstartEnd !== -1 ? lstartEnd : matchLstartSlow(s, t7Start, end)
    if (resolvedEnd !== -1) {
      const cmdStart = skipWhitespace(s, resolvedEnd, end)
      if (
        cmdStart > resolvedEnd &&
        cmdStart < end &&
        (termMask === 0 || !hasMaskedLineTerminator(s, cmdStart, end, termMask))
      ) {
        cur.ttyStart = t6Start
        cur.ttyEnd = t6End
        cur.startStart = t7Start
        cur.startEnd = resolvedEnd
        cur.cmdStart = cmdStart
        return 2
      }
    }
  }

  if (t7Start > t6End && t7Start < end) {
    let i = t7Start
    while (i < end) {
      const d = s.charCodeAt(i) - 0x30
      if (d < 0 || d > 9) {
        break
      }
      i++
    }
    if (i > t7Start && i < end) {
      const sep = s.charCodeAt(i)
      if (sep === 0x20 || (!isPrintableAsciiNonWs(sep) && isWhitespaceCode(sep))) {
        const cmdStart = skipWhitespace(s, i, end)
        if (
          cmdStart < end &&
          (termMask === 0 || !hasMaskedLineTerminator(s, cmdStart, end, termMask))
        ) {
          cur.ttyStart = t6Start
          cur.ttyEnd = t6End
          cur.startStart = t7Start
          cur.startEnd = i
          cur.cmdStart = cmdStart
          return 2
        }
      }
    }
  }

  if (termMask !== 0 && hasMaskedLineTerminator(s, t6Start, end, termMask)) {
    return 0
  }
  cur.cmdStart = t6Start
  return 1
}

function packAscii3(s: string, i: number): number {
  const a = s.charCodeAt(i)
  const b = s.charCodeAt(i + 1)
  const c = s.charCodeAt(i + 2)
  return ((a | b | c) & ~0x7f) !== 0 ? -1 : (a << 16) | (b << 8) | c
}

const WDAY_MON = 0x4d6f6e
const WDAY_TUE = 0x547565
const WDAY_WED = 0x576564
const WDAY_THU = 0x546875
const WDAY_FRI = 0x467269
const WDAY_SAT = 0x536174
const WDAY_SUN = 0x53756e

function monthNumberFromAscii3(code: number): number {
  switch (code) {
    case 0x4a616e:
      return 1
    case 0x466562:
      return 2
    case 0x4d6172:
      return 3
    case 0x417072:
      return 4
    case 0x4d6179:
      return 5
    case 0x4a756e:
      return 6
    case 0x4a756c:
      return 7
    case 0x417567:
      return 8
    case 0x536570:
      return 9
    case 0x4f6374:
      return 10
    case 0x4e6f76:
      return 11
    case 0x446563:
      return 12
    default:
      return 0
  }
}

function isTwoDigitBound(s: string, i: number, max: number): boolean {
  const hi = s.charCodeAt(i) - 0x30
  const lo = s.charCodeAt(i + 1) - 0x30
  return hi >= 0 && hi <= 9 && lo >= 0 && lo <= 9 && hi * 10 + lo <= max
}

/** Validate `lstart` matching `/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s/` + finite `Date.parse`, avoiding `Date.parse` for C-locale timestamps. */
export function isValidWeekdayDate(s: string, start: number, end: number): boolean {
  if (end - start < 4 || !isWhitespaceCode(s.charCodeAt(start + 3))) {
    return false
  }
  const wday = packAscii3(s, start)
  if (
    wday !== WDAY_MON &&
    wday !== WDAY_TUE &&
    wday !== WDAY_WED &&
    wday !== WDAY_THU &&
    wday !== WDAY_FRI &&
    wday !== WDAY_SAT &&
    wday !== WDAY_SUN
  ) {
    return false
  }
  // Fast path: 24-char C-locale `WWW MMM [ ]D HH:MM:SS YYYY`
  if (
    end - start === 24 &&
    s.charCodeAt(start + 3) === 0x20 &&
    s.charCodeAt(start + 7) === 0x20 &&
    s.charCodeAt(start + 10) === 0x20 &&
    s.charCodeAt(start + 13) === 0x3a &&
    s.charCodeAt(start + 16) === 0x3a &&
    s.charCodeAt(start + 19) === 0x20
  ) {
    const month = monthNumberFromAscii3(packAscii3(s, start + 4))
    const d0 = s.charCodeAt(start + 8)
    const d1 = s.charCodeAt(start + 9) - 0x30
    const day = d0 === 0x20 ? d1 : d0 >= 0x30 && d0 <= 0x39 ? (d0 - 0x30) * 10 + d1 : -1
    if (
      month !== 0 &&
      d1 >= 0 &&
      d1 <= 9 &&
      day >= 1 &&
      isTwoDigitBound(s, start + 11, 23) &&
      isTwoDigitBound(s, start + 14, 59) &&
      isTwoDigitBound(s, start + 17, 59) &&
      isAsciiDigits(s, start + 20, end)
    ) {
      const year =
        (s.charCodeAt(start + 20) - 0x30) * 1000 +
        (s.charCodeAt(start + 21) - 0x30) * 100 +
        (s.charCodeAt(start + 22) - 0x30) * 10 +
        (s.charCodeAt(start + 23) - 0x30)
      if (year >= 1970) {
        const maxDay =
          month === 2
            ? (year & 3) === 0 && (year % 100 !== 0 || year % 400 === 0)
              ? 29
              : 28
            : month === 4 || month === 6 || month === 9 || month === 11
              ? 30
              : 31
        if (day <= maxDay) {
          return true
        }
      }
    }
  }
  return Number.isFinite(Date.parse(s.slice(start, end)))
}
