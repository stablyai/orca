// Adapted from smol-toml (BSD-3-Clause), Copyright (c) Squirrel Chat et al. See ./LICENSE.

import { isDecimalDigit, type TomlCursor } from './toml-cursor'
import { throwTomlError } from './toml-error'
import { parseTomlNumber } from './toml-primitives'

const DATE_TIME_RE =
  /^(\d{4}-\d{2}-\d{2})?[Tt ]?(?:(\d{2}):\d{2}(?::\d{2}(?:\.\d+)?)?)?(Z|z|[-+]\d{2}:\d{2})?$/i

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) {
    return false
  }
  if (month === 2) {
    const leap = (year & 3) === 0 && (year % 100 !== 0 || year % 400 === 0)
    return day <= (leap ? 29 : 28)
  }
  if (month === 4 || month === 6 || month === 9 || month === 11) {
    return day <= 30
  }
  return day <= 31
}

export class TomlDate extends Date {
  #hasDate = false
  #hasTime = false
  #offset: string | null = null

  constructor(date: string | Date, fastType?: 1 | 2 | 3 | 4, unsafeDelim?: boolean) {
    let hasDate = true
    let hasTime = true
    let offset: string | null = 'Z'
    let input: string | Date = date

    if (typeof input === 'string') {
      if (fastType !== undefined) {
        if (fastType < 3) {
          if (Number(input.slice(11, 13)) > 23) {
            input = ''
          } else {
            if (fastType === 2) {
              offset = null
              input += 'Z'
            } else {
              const tail = input.charCodeAt(input.length - 1)
              if (tail === 0x7a) {
                input = `${input.slice(0, -1)}Z`
              } else if (tail !== 0x5a) {
                offset = input.slice(-6)
              }
            }
            if (unsafeDelim) {
              input = `${input.slice(0, 10)}T${input.slice(11)}`
            }
          }
        } else if (fastType === 4) {
          input = Number(input.slice(0, 2)) > 23 ? '' : `0000-01-01T${input}Z`
        }
        hasDate = fastType !== 4
        hasTime = fastType !== 3
      } else {
        const match = DATE_TIME_RE.exec(input)
        if (match) {
          if (match[1]) {
            const year = Number(match[1].slice(0, 4))
            const month = Number(match[1].slice(5, 7))
            const day = Number(match[1].slice(8, 10))
            if (!isValidCalendarDate(year, month, day)) {
              input = ''
            }
          } else {
            hasDate = false
            input = `0000-01-01T${input}`
          }
          if (input !== '') {
            hasTime = Boolean(match[2])
            if (hasTime) {
              const sep = input.charCodeAt(10)
              if (sep === 0x20 || sep === 0x74) {
                input = `${input.slice(0, 10)}T${input.slice(11)}`
              }
            }
            if (match[2] && Number(match[2]) > 23) {
              input = ''
            } else {
              const rawOffset = match[3]
              offset = rawOffset ? (rawOffset === 'z' ? 'Z' : rawOffset) : null
              if (rawOffset === 'z') {
                input = `${input.slice(0, -1)}Z`
              } else if (!offset && hasTime) {
                input += 'Z'
              }
            }
          }
        } else {
          input = ''
        }
      }
    }

    super(input)
    if (!Number.isNaN(this.getTime())) {
      this.#hasDate = hasDate
      this.#hasTime = hasTime
      this.#offset = offset
    }
  }

  isDateTime(): boolean {
    return this.#hasDate && this.#hasTime
  }

  isLocal(): boolean {
    return !this.#hasDate || !this.#hasTime || this.#offset === null
  }

  isDate(): boolean {
    return this.#hasDate && !this.#hasTime
  }

  isTime(): boolean {
    return this.#hasTime && !this.#hasDate
  }

  isValid(): boolean {
    return this.#hasDate || this.#hasTime
  }

  override toISOString(): string {
    const iso = super.toISOString()
    if (this.isDate()) {
      return iso.slice(0, 10)
    }
    if (this.isTime()) {
      return iso.slice(11, 23)
    }
    if (this.#offset === null) {
      return iso.slice(0, -1)
    }
    if (this.#offset === 'Z' || this.#offset === 'z') {
      return iso
    }
    let offsetMinutes = Number(this.#offset.slice(1, 3)) * 60 + Number(this.#offset.slice(4, 6))
    offsetMinutes = this.#offset.charCodeAt(0) === 0x2d ? offsetMinutes : -offsetMinutes
    const offsetDate = new Date(this.getTime() - offsetMinutes * 60_000)
    return `${offsetDate.toISOString().slice(0, -1)}${this.#offset}`
  }
}

function createValidatedTomlDate(
  source: string,
  text: string,
  fastType: 1 | 2 | 3 | 4,
  unsafeDelim: boolean,
  errPtr: number
): TomlDate {
  const date = new TomlDate(text, fastType, unsafeDelim)
  if (!date.isValid()) {
    throwTomlError('invalid date', source, errPtr)
  }
  return date
}

export function parseTomlDateOrNumber(
  ctx: TomlCursor,
  startChr: number,
  endChr: number
): TomlDate | number | bigint {
  const s = ctx.s
  const startPtr = ctx.p
  const y1 = s.charCodeAt(startPtr + 1)
  const y2 = s.charCodeAt(startPtr + 2)
  const y3 = s.charCodeAt(startPtr + 3)
  if (
    !isDecimalDigit(startChr) ||
    !isDecimalDigit(y1) ||
    !isDecimalDigit(y2) ||
    !isDecimalDigit(y3)
  ) {
    return parseTomlNumber(ctx, startPtr, startChr, 0, endChr)
  }
  const m0 = s.charCodeAt(startPtr + 5)
  const m1 = s.charCodeAt(startPtr + 6)
  const d0 = s.charCodeAt(startPtr + 8)
  const d1 = s.charCodeAt(startPtr + 9)
  if (!isDecimalDigit(m0) || !isDecimalDigit(m1) || !isDecimalDigit(d0) || !isDecimalDigit(d1)) {
    throwTomlError('invalid date-time: date part is malformed', s, startPtr)
  }
  const year = (startChr - 0x30) * 1000 + (y1 - 0x30) * 100 + (y2 - 0x30) * 10 + (y3 - 0x30)
  const month = (m0 - 0x30) * 10 + (m1 - 0x30)
  const day = (d0 - 0x30) * 10 + (d1 - 0x30)
  if (!isValidCalendarDate(year, month, day)) {
    throwTomlError('invalid date', s, startPtr)
  }

  ctx.p = startPtr + 10
  let unsafeSeparator = false
  const sep = ctx.p < ctx.len ? s.charCodeAt(ctx.p) : 0
  if (sep === 0x74) {
    unsafeSeparator = true
  } else if (sep !== 0x54) {
    if (sep !== 0x20 || !isDecimalDigit(s.charCodeAt(ctx.p + 1))) {
      return createValidatedTomlDate(s, s.slice(startPtr, ctx.p), 3, false, startPtr)
    }
    unsafeSeparator = true
  }

  if (
    !isDecimalDigit(s.charCodeAt(ctx.p + 1)) ||
    !isDecimalDigit(s.charCodeAt(ctx.p + 2)) ||
    s.charCodeAt(ctx.p + 3) !== 0x3a ||
    !isDecimalDigit(s.charCodeAt(ctx.p + 4)) ||
    !isDecimalDigit(s.charCodeAt(ctx.p + 5))
  ) {
    throwTomlError('invalid date-time: time part is malformed', s, startPtr)
  }
  ctx.p += 6
  if (s.charCodeAt(ctx.p) === 0x3a) {
    if (!isDecimalDigit(s.charCodeAt(ctx.p + 1)) || !isDecimalDigit(s.charCodeAt(ctx.p + 2))) {
      throwTomlError('invalid date-time: time part is malformed', s, startPtr)
    }
    ctx.p += 3
    if (s.charCodeAt(ctx.p) === 0x2e) {
      if (!isDecimalDigit(s.charCodeAt(++ctx.p))) {
        throwTomlError('invalid date', s, startPtr)
      }
      while (isDecimalDigit(s.charCodeAt(++ctx.p))) {
        // scan fractional digits
      }
    }
  }
  const tz = ctx.p < ctx.len ? s.charCodeAt(ctx.p) : 0
  if (tz === 0x5a || tz === 0x7a) {
    const text = s.slice(startPtr, ++ctx.p)
    return createValidatedTomlDate(s, text, 1, unsafeSeparator, startPtr)
  }
  if (tz === 0x2b || tz === 0x2d) {
    if (
      !isDecimalDigit(s.charCodeAt(ctx.p + 1)) ||
      !isDecimalDigit(s.charCodeAt(ctx.p + 2)) ||
      s.charCodeAt(ctx.p + 3) !== 0x3a ||
      !isDecimalDigit(s.charCodeAt(ctx.p + 4)) ||
      !isDecimalDigit(s.charCodeAt(ctx.p + 5))
    ) {
      throwTomlError('invalid date', s, startPtr)
    }
    ctx.p += 6
    const text = s.slice(startPtr, ctx.p)
    return createValidatedTomlDate(s, text, 1, unsafeSeparator, startPtr)
  }
  return createValidatedTomlDate(s, s.slice(startPtr, ctx.p), 2, unsafeSeparator, startPtr)
}

export function parseTomlTimeOrNumber(
  ctx: TomlCursor,
  startChr: number,
  endChr: number
): TomlDate | number | bigint {
  const s = ctx.s
  const startPtr = ctx.p
  if (!isDecimalDigit(startChr) || !isDecimalDigit(s.charCodeAt(startPtr + 1))) {
    return parseTomlNumber(ctx, startPtr, startChr, 0, endChr)
  }
  if (!isDecimalDigit(s.charCodeAt(startPtr + 3)) || !isDecimalDigit(s.charCodeAt(startPtr + 4))) {
    throwTomlError('invalid date', s, startPtr)
  }
  ctx.p = startPtr + 5
  if (s.charCodeAt(ctx.p) === 0x3a) {
    if (!isDecimalDigit(s.charCodeAt(ctx.p + 1)) || !isDecimalDigit(s.charCodeAt(ctx.p + 2))) {
      throwTomlError('invalid date', s, startPtr)
    }
    ctx.p += 3
    if (s.charCodeAt(ctx.p) === 0x2e) {
      if (!isDecimalDigit(s.charCodeAt(++ctx.p))) {
        throwTomlError('invalid date', s, startPtr)
      }
      while (isDecimalDigit(s.charCodeAt(++ctx.p))) {
        // scan fractional digits
      }
    }
  }
  return createValidatedTomlDate(s, s.slice(startPtr, ctx.p), 4, false, startPtr)
}
