// Adapted from smol-toml (BSD-3-Clause), Copyright (c) Squirrel Chat et al. See ./LICENSE.

import { isDecimalDigit, isDigitInBase, isEndOfValue, type TomlCursor } from './toml-cursor'
import { throwTomlError } from './toml-error'

function decodeHexEscape(s: string, p: number, digits: number, errPtr: number): number {
  let value = 0
  for (let j = 0; j < digits; j++) {
    const hex = s.charCodeAt(p + j)
    const digit =
      hex >= 0x30 && hex <= 0x39
        ? hex - 0x30
        : hex >= 0x41 && hex <= 0x46
          ? hex - 0x37
          : hex >= 0x61 && hex <= 0x66
            ? hex - 0x57
            : -1
    if (digit < 0) {
      throwTomlError('invalid non-hex character in unicode escape', s, p + j)
    }
    value = (value << 4) | digit
  }
  if (value < 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) {
    throwTomlError('invalid unicode escape', s, errPtr)
  }
  return value
}

function decodeSimpleEscape(c: number, s: string, p: number): string {
  if (c === 0x62) {
    return '\b'
  }
  if (c === 0x74) {
    return '\t'
  }
  if (c === 0x6e) {
    return '\n'
  }
  if (c === 0x66) {
    return '\f'
  }
  if (c === 0x72) {
    return '\r'
  }
  if (c === 0x65) {
    return '\x1b'
  }
  if (c === 0x22) {
    return '"'
  }
  if (c === 0x5c) {
    return '\\'
  }
  throwTomlError('unrecognised escape sequence', s, p)
}

function parseBasicStringWithEscapes(
  ctx: TomlCursor,
  startPtr: number,
  initialSliceStart: number,
  firstBackslash: number
): string {
  const s = ctx.s
  const len = ctx.len
  let parsed = s.slice(initialSliceStart, firstBackslash)
  let p = firstBackslash + 1
  let sliceStart = p
  let inEscape = true

  for (; p < len; p++) {
    const c = s.charCodeAt(p)
    if ((c < 0x20 && c !== 0x09) || c === 0x7f) {
      throwTomlError('control characters are not allowed in strings', s, p)
    }
    if (inEscape) {
      if (c === 0x78 || c === 0x75 || c === 0x55) {
        const digits = c === 0x78 ? 2 : c === 0x75 ? 4 : 8
        const codePoint = decodeHexEscape(s, p + 1, digits, p - 1)
        parsed += String.fromCodePoint(codePoint)
        p += digits
      } else {
        parsed += decodeSimpleEscape(c, s, p)
      }
      sliceStart = p + 1
      inEscape = false
    } else if (c === 0x22) {
      if (p > sliceStart) {
        parsed += s.slice(sliceStart, p)
      }
      ctx.p = p + 1
      return parsed
    } else if (c === 0x5c) {
      if (p > sliceStart) {
        parsed += s.slice(sliceStart, p)
      }
      inEscape = true
    }
  }
  throwTomlError('unfinished string', s, startPtr)
}

function parseMultilineTomlString(
  ctx: TomlCursor,
  startPtr: number,
  afterFirstQuote: number,
  first: number,
  isLiteral: boolean
): string {
  const s = ctx.s
  const len = ctx.len
  let p = afterFirstQuote + 2
  const next = s.charCodeAt(p)
  if (next === 0x0a) {
    p++
  } else if (next === 0x0d && s.charCodeAt(p + 1) === 0x0a) {
    p += 2
  }

  let parsed = ''
  let sliceStart = p
  // 0=normal, 1=escape, 2=line-ending ws (no newline yet), 3=line-ending ws (after newline)
  let state = 0

  for (; p < len; p++) {
    const c = s.charCodeAt(p)
    if (c === 0x0a || (c === 0x0d && s.charCodeAt(p + 1) === 0x0a)) {
      state = state !== 0 ? 3 : 0
    } else if ((c < 0x20 && c !== 0x09) || c === 0x7f) {
      throwTomlError('control characters are not allowed in strings', s, p)
    } else if (
      (state === 0 || state === 3) &&
      c === first &&
      s.charCodeAt(p + 1) === first &&
      s.charCodeAt(p + 2) === first
    ) {
      const quoteStart = p
      if (s.charCodeAt(p + 3) === first) {
        p++
      }
      if (s.charCodeAt(p + 3) === first) {
        p++
      }
      if (state === 0) {
        const segment = s.slice(sliceStart, p)
        parsed = parsed.length > 0 ? parsed + segment : segment
      } else if (p > quoteStart) {
        parsed += s.slice(quoteStart, p)
      }
      ctx.p = p + 3
      return parsed
    } else if (state === 0) {
      if (!isLiteral && c === 0x5c) {
        parsed += s.slice(sliceStart, p)
        sliceStart = p
        state = 1
      }
    } else if (state === 1) {
      if (c === 0x78 || c === 0x75 || c === 0x55) {
        const digits = c === 0x78 ? 2 : c === 0x75 ? 4 : 8
        const codePoint = decodeHexEscape(s, p + 1, digits, p - 1)
        parsed += String.fromCodePoint(codePoint)
        p += digits
        sliceStart = p + 1
        state = 0
      } else if (c === 0x20 || c === 0x09) {
        state = 2
      } else {
        parsed += decodeSimpleEscape(c, s, p)
        sliceStart = p + 1
        state = 0
      }
    } else if (c !== 0x20 && c !== 0x09) {
      if (state === 2) {
        throwTomlError('invalid escape: only line-ending whitespace may be escaped', s, sliceStart)
      }
      state = !isLiteral && c === 0x5c ? 1 : 0
      sliceStart = p
    }
  }
  throwTomlError('unfinished string', s, startPtr)
}

export function parseTomlString(ctx: TomlCursor): string {
  const s = ctx.s
  const len = ctx.len
  const startPtr = ctx.p
  let p = startPtr
  const first = s.charCodeAt(p++)
  const isLiteral = first === 0x27
  const isMultiline = first === s.charCodeAt(p) && first === s.charCodeAt(p + 1)

  if (!isMultiline) {
    const sliceStart = p
    if (isLiteral) {
      for (; p < len; p++) {
        const c = s.charCodeAt(p)
        if (c === 0x27) {
          ctx.p = p + 1
          return s.slice(sliceStart, p)
        }
        if ((c < 0x20 && c !== 0x09) || c === 0x7f) {
          throwTomlError('control characters are not allowed in strings', s, p)
        }
      }
      throwTomlError('unfinished string', s, startPtr)
    }
    for (; p < len; p++) {
      const c = s.charCodeAt(p)
      if (c === 0x22) {
        ctx.p = p + 1
        return s.slice(sliceStart, p)
      }
      if (c === 0x5c) {
        return parseBasicStringWithEscapes(ctx, startPtr, sliceStart, p)
      }
      if ((c < 0x20 && c !== 0x09) || c === 0x7f) {
        throwTomlError('control characters are not allowed in strings', s, p)
      }
    }
    throwTomlError('unfinished string', s, startPtr)
  }

  return parseMultilineTomlString(ctx, startPtr, p, first, isLiteral)
}

function parseIntegerSlow(
  ctx: TomlCursor,
  raw: string,
  base: number,
  startPtr: number
): number | bigint {
  if (ctx.bi !== 1) {
    const val = Number.parseInt(raw, base)
    if (Number.isSafeInteger(val)) {
      return val
    }
    if (ctx.bi === 0) {
      throwTomlError('integer value cannot be represented losslessly', ctx.s, startPtr)
    }
  }
  return base === 10 ? BigInt(raw) : BigInt((base === 2 ? '0b' : base === 8 ? '0o' : '0x') + raw)
}

function parseIntegerBaseN(
  ctx: TomlCursor,
  startPtr: number,
  base: number,
  endChr: number
): number | bigint {
  const s = ctx.s
  const len = ctx.len
  let p = ctx.p
  // bit 0: underscore forbidden / trailing underscore; bit 1: saw underscore
  let underscore = 1
  let acc = 0
  let digits = 0
  const maxSafeDigits = base === 16 ? 13 : base === 8 ? 17 : 53

  while (++p < len) {
    const c = s.charCodeAt(p)
    if (isEndOfValue(c, endChr)) {
      break
    }
    if (c === 0x5f) {
      if ((underscore & 1) !== 0) {
        throwTomlError('illegal underscore', s, p)
      }
      underscore = 3
    } else if (!isDigitInBase(c, base)) {
      throwTomlError('illegal character in numeric literal', s, p)
    } else {
      if ((underscore & 1) !== 0) {
        underscore--
      }
      digits++
      if (digits <= maxSafeDigits) {
        const d = c <= 0x39 ? c - 0x30 : c <= 0x46 ? c - 0x37 : c - 0x57
        acc = acc * base + d
      }
    }
  }
  ctx.p = p
  if ((underscore & 1) !== 0) {
    throwTomlError('unfinished numeric value', s, startPtr)
  }
  if (ctx.bi !== 1 && digits <= maxSafeDigits) {
    return acc
  }
  let raw = s.slice(startPtr + 2, p)
  if (underscore !== 0) {
    raw = raw.replaceAll('_', '')
  }
  return parseIntegerSlow(ctx, raw, base, startPtr)
}

export function parseTomlNumber(
  ctx: TomlCursor,
  startPtr: number,
  startChr: number,
  sign: number,
  endChr: number
): number | bigint {
  const s = ctx.s
  const len = ctx.len
  let p = ctx.p
  let c = startChr
  let state = 0
  let hasUnderscores = false
  let intAcc = 0
  let intDigits = 0

  if (c === 0x69) {
    if (s.charCodeAt(++p) !== 0x6e || s.charCodeAt(++p) !== 0x66) {
      throwTomlError('invalid value', s, startPtr)
    }
    ctx.p = p + 1
    return (sign || 1) / 0
  }
  if (c === 0x6e) {
    if (s.charCodeAt(++p) !== 0x61 || s.charCodeAt(++p) !== 0x6e) {
      throwTomlError('invalid value', s, startPtr)
    }
    ctx.p = p + 1
    return Number.NaN
  }

  if (c === 0x30) {
    p++
    if (p >= len || isEndOfValue((c = s.charCodeAt(p)), endChr)) {
      ctx.p = p
      return ctx.bi === 1 ? 0n : 0
    }
    if (sign === 0) {
      ctx.p = p
      if (c === 0x78) {
        return parseIntegerBaseN(ctx, startPtr, 16, endChr)
      }
      if (c === 0x62) {
        return parseIntegerBaseN(ctx, startPtr, 2, endChr)
      }
      if (c === 0x6f) {
        return parseIntegerBaseN(ctx, startPtr, 8, endChr)
      }
    }
    if (c === 0x2e) {
      state = 2
    } else if (c === 0x65 || c === 0x45) {
      state = 4
    } else {
      throwTomlError('illegal leading zero', s, startPtr)
    }
  } else if (!isDecimalDigit(c)) {
    throwTomlError('invalid value', s, startPtr)
  } else {
    intAcc = c - 0x30
    intDigits = 1
  }

  while (++p < len) {
    c = s.charCodeAt(p)
    if (isEndOfValue(c, endChr)) {
      break
    }
    if (state === 0) {
      state = 1
    }
    if (c === 0x5f) {
      if ((state & 1) === 0) {
        throwTomlError('illegal underscore', s, p)
      }
      state += 11
      hasUnderscores = true
    } else if (state === 1 && c === 0x2e) {
      state = 2
    } else if ((state === 1 || state === 3) && (c === 0x65 || c === 0x45)) {
      state = 4
    } else if (state === 4 && (c === 0x2b || c === 0x2d)) {
      state = 6
    } else if (!isDecimalDigit(c)) {
      throwTomlError('illegal character in numeric literal', s, p)
    } else {
      if (state === 1 || state === 12) {
        intDigits++
        if (intDigits <= 15) {
          intAcc = intAcc * 10 + (c - 0x30)
        }
      }
      if (state > 9) {
        state -= 11
      } else if ((state & 1) === 0) {
        state++
      }
    }
  }

  ctx.p = p
  if (state === 0) {
    const val = (startChr - 0x30) * (sign || 1)
    return ctx.bi === 1 ? BigInt(val) : val
  }
  if ((state & 1) === 0) {
    throwTomlError('unfinished numeric value', s, startPtr)
  }
  if (state === 1 && ctx.bi !== 1 && intDigits <= 15) {
    return sign < 0 ? -intAcc : intAcc
  }
  let raw = s.slice(startPtr, p)
  if (hasUnderscores) {
    raw = raw.replaceAll('_', '')
  }
  return state > 1 ? Number.parseFloat(raw) : parseIntegerSlow(ctx, raw, 10, startPtr)
}
