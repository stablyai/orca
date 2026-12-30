// Adapted from smol-toml (BSD-3-Clause), Copyright (c) Squirrel Chat et al. See ./LICENSE.

import { throwTomlError } from './toml-error'

export class TomlCursor {
  readonly s: string
  readonly len: number
  p: number
  d: number
  readonly bi: 0 | 1 | 2
  readonly uk: 0 | 1 | 2

  constructor(source: string, maxDepth: number, bigIntMode: 0 | 1 | 2, unsafeKeyMode: 0 | 1 | 2) {
    this.s = source
    this.len = source.length
    this.p = 0
    this.d = maxDepth
    this.bi = bigIntMode
    this.uk = unsafeKeyMode
  }
}

// Bit flags in ASCII lookup table: 1=bare key, 2=decimal digit, 4=hex digit, 8=end-of-value ws/comment.
export const CHAR_BARE_KEY = 1
const CHAR_DIGIT = 2
const CHAR_HEX = 4
const CHAR_EOV = 8

function buildAsciiClassTable(): Uint8Array {
  const table = new Uint8Array(128)
  for (let c = 0x30; c <= 0x39; c++) {
    table[c] |= CHAR_BARE_KEY | CHAR_DIGIT | CHAR_HEX
  }
  for (let c = 0x41; c <= 0x5a; c++) {
    table[c] |= CHAR_BARE_KEY | (c <= 0x46 ? CHAR_HEX : 0)
  }
  for (let c = 0x61; c <= 0x7a; c++) {
    table[c] |= CHAR_BARE_KEY | (c <= 0x66 ? CHAR_HEX : 0)
  }
  table[0x2d] |= CHAR_BARE_KEY // -
  table[0x5f] |= CHAR_BARE_KEY // _
  table[0x09] |= CHAR_EOV // \t
  table[0x0a] |= CHAR_EOV // \n
  table[0x0d] |= CHAR_EOV // \r
  table[0x20] |= CHAR_EOV // space
  table[0x23] |= CHAR_EOV // #
  return table
}

export const ASCII_CLASS = buildAsciiClassTable()

export function isDecimalDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39
}

export function isDigitInBase(code: number, base: number): boolean {
  if (base === 16) {
    return code < 128 && (ASCII_CLASS[code]! & CHAR_HEX) !== 0
  }
  return code >= 0x30 && code < 0x30 + base
}

export function isEndOfValue(code: number, delim: number): boolean {
  return (
    (code < 128 && (ASCII_CLASS[code]! & CHAR_EOV) !== 0) ||
    (delim !== 0 && (code === delim || code === 0x2c))
  )
}

function skipTomlComment(ctx: TomlCursor): void {
  const s = ctx.s
  const len = ctx.len
  let p = ctx.p
  for (; p < len; p++) {
    const c = s.charCodeAt(p)
    if (c === 0x0a) {
      break
    }
    if (c === 0x0d && s.charCodeAt(p + 1) === 0x0a) {
      p++
      break
    }
    if ((c < 0x20 && c !== 0x09) || c === 0x7f) {
      throwTomlError('control characters are not allowed in comments', s, p)
    }
  }
  ctx.p = p
}

export function skipTomlVoid(ctx: TomlCursor, banNewLines = false, banComments = false): void {
  const s = ctx.s
  const len = ctx.len
  let p = ctx.p
  while (p < len) {
    let c = 0
    while (p < len) {
      c = s.charCodeAt(p)
      if (c === 0x20 || c === 0x09) {
        p++
      } else if (!banNewLines && (c === 0x0a || (c === 0x0d && s.charCodeAt(p + 1) === 0x0a))) {
        p++
      } else {
        break
      }
    }
    if (p >= len || banComments || c !== 0x23) {
      break
    }
    ctx.p = p
    skipTomlComment(ctx)
    p = ctx.p
  }
  ctx.p = p
}
