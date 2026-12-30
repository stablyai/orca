// Adapted from smol-toml (BSD-3-Clause), Copyright (c) Squirrel Chat et al. See ./LICENSE.

import { ASCII_CLASS, CHAR_BARE_KEY, type TomlCursor } from './toml-cursor'
import { throwTomlError } from './toml-error'
import { parseTomlString } from './toml-primitives'

export function parseTomlKeyInto(ctx: TomlCursor, buf: string[], end: number): number {
  const s = ctx.s
  const len = ctx.len
  const startPtr = ctx.p

  // Fast path for single bare key (`key = ...` or `[key]`), which accounts for >90% of lines.
  if (startPtr < len) {
    let fc = s.charCodeAt(startPtr)
    if (fc < 128 && (ASCII_CLASS[fc]! & CHAR_BARE_KEY) !== 0) {
      let kEnd = startPtr + 1
      while (kEnd < len) {
        fc = s.charCodeAt(kEnd)
        if (fc >= 128 || (ASCII_CLASS[fc]! & CHAR_BARE_KEY) === 0) {
          break
        }
        kEnd++
      }
      let after = kEnd
      while (after < len && (fc === 0x20 || fc === 0x09)) {
        after++
        fc = after < len ? s.charCodeAt(after) : 0
      }
      if (after < len && fc === end) {
        ctx.p = after + 1
        buf[0] = s.slice(startPtr, kEnd)
        return 1
      }
    }
  }

  let p = startPtr
  let state = 0
  let sliceStart = p
  let count = 0

  while (p < len) {
    const c = s.charCodeAt(p)
    if (c === end) {
      if (state === 0) {
        throwTomlError('unexpected end of key', s, p)
      }
      if (state === 1) {
        buf[count++] = s.slice(sliceStart, p)
      }
      ctx.p = p + 1
      return count
    }
    if (c === 0x2e) {
      if (state === 0) {
        throwTomlError('illegal empty bare key', s, p)
      }
      if (state === 1) {
        buf[count++] = s.slice(sliceStart, p)
      }
      state = 0
    } else if (state === 0 && (c === 0x22 || c === 0x27)) {
      if (c === s.charCodeAt(p + 1) && c === s.charCodeAt(p + 2)) {
        throwTomlError('illegal quoted key: multiline strings are not allowed', s, p)
      }
      ctx.p = p
      buf[count++] = parseTomlString(ctx)
      p = ctx.p - 1
      state = 2
    } else if (c === 0x20 || c === 0x09) {
      if (state === 1) {
        buf[count++] = s.slice(sliceStart, p)
        state = 2
      }
    } else if (state === 2 || c >= 128 || (ASCII_CLASS[c]! & CHAR_BARE_KEY) === 0) {
      throwTomlError('illegal character in key', s, p)
    } else if (state === 0) {
      state = 1
      sliceStart = p
    }
    p++
  }
  throwTomlError('incomplete key-value: cannot find end of key', s, startPtr)
}
