// Adapted from jsonc-parser (MIT), Copyright (c) Microsoft Corporation. See ./LICENSE.

import {
  SCAN_ERROR_INVALID_CHARACTER,
  SCAN_ERROR_INVALID_ESCAPE_CHARACTER,
  SCAN_ERROR_INVALID_UNICODE,
  SCAN_ERROR_NONE,
  SCAN_ERROR_UNEXPECTED_END_OF_STRING,
  SYNTAX_FALSE,
  SYNTAX_NULL,
  SYNTAX_TRUE,
  SYNTAX_UNKNOWN,
  type ScanErrorCode,
  type SyntaxKindCode
} from './jsonc-types'

export function isUnknownContentCharacter(code: number): boolean {
  return !(
    code === 0x20 ||
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0d ||
    code === 0x7d ||
    code === 0x5d ||
    code === 0x7b ||
    code === 0x5b ||
    code === 0x22 ||
    code === 0x3a ||
    code === 0x2c ||
    code === 0x2f
  )
}

export function classifyWordToken(text: string, start: number, tokLen: number): SyntaxKindCode {
  if (tokLen === 4) {
    const c0 = text.charCodeAt(start)
    if (
      c0 === 0x74 &&
      text.charCodeAt(start + 1) === 0x72 &&
      text.charCodeAt(start + 2) === 0x75 &&
      text.charCodeAt(start + 3) === 0x65
    ) {
      return SYNTAX_TRUE
    }
    if (
      c0 === 0x6e &&
      text.charCodeAt(start + 1) === 0x75 &&
      text.charCodeAt(start + 2) === 0x6c &&
      text.charCodeAt(start + 3) === 0x6c
    ) {
      return SYNTAX_NULL
    }
  } else if (
    tokLen === 5 &&
    text.charCodeAt(start) === 0x66 &&
    text.charCodeAt(start + 1) === 0x61 &&
    text.charCodeAt(start + 2) === 0x6c &&
    text.charCodeAt(start + 3) === 0x73 &&
    text.charCodeAt(start + 4) === 0x65
  ) {
    return SYNTAX_FALSE
  }
  return SYNTAX_UNKNOWN
}

type EscapedStringScanResult = {
  pos: number
  value: string
  scanError: ScanErrorCode
}

function scanHex4(text: string, pos: number): number {
  let value = 0
  for (let digits = 0; digits < 4; digits++) {
    const ch = text.charCodeAt(pos + digits)
    if (ch >= 0x30 && ch <= 0x39) {
      value = value * 16 + ch - 0x30
    } else if (ch >= 0x41 && ch <= 0x46) {
      value = value * 16 + ch - 0x37
    } else if (ch >= 0x61 && ch <= 0x66) {
      value = value * 16 + ch - 0x57
    } else {
      return -1 - digits
    }
  }
  return value
}

/** Slow-path string scanner entered when a backslash or control character is encountered. */
export function scanEscapedString(
  text: string,
  len: number,
  fastStart: number,
  breakPos: number
): EscapedStringScanResult {
  let p = breakPos
  let result = p > fastStart ? text.slice(fastStart, p) : ''
  let start = p
  let scanError: ScanErrorCode = SCAN_ERROR_NONE

  while (true) {
    if (p >= len) {
      if (p > start) {
        result += text.slice(start, p)
      }
      scanError = SCAN_ERROR_UNEXPECTED_END_OF_STRING
      break
    }
    const ch = text.charCodeAt(p)
    if (ch === 0x22) {
      if (p > start) {
        result += text.slice(start, p)
      }
      p++
      break
    }
    if (ch === 0x5c) {
      if (p > start) {
        result += text.slice(start, p)
      }
      p++
      if (p >= len) {
        scanError = SCAN_ERROR_UNEXPECTED_END_OF_STRING
        break
      }
      const ch2 = text.charCodeAt(p++)
      switch (ch2) {
        case 0x22:
          result += '"'
          break
        case 0x5c:
          result += '\\'
          break
        case 0x2f:
          result += '/'
          break
        case 0x62:
          result += '\b'
          break
        case 0x66:
          result += '\f'
          break
        case 0x6e:
          result += '\n'
          break
        case 0x72:
          result += '\r'
          break
        case 0x74:
          result += '\t'
          break
        case 0x75: {
          const hex = scanHex4(text, p)
          if (hex >= 0) {
            p += 4
            result += String.fromCharCode(hex)
          } else {
            p += -1 - hex
            scanError = SCAN_ERROR_INVALID_UNICODE
          }
          break
        }
        default:
          scanError = SCAN_ERROR_INVALID_ESCAPE_CHARACTER
      }
      start = p
      continue
    }
    if (ch <= 0x1f) {
      if (ch === 0x0a || ch === 0x0d) {
        if (p > start) {
          result += text.slice(start, p)
        }
        scanError = SCAN_ERROR_UNEXPECTED_END_OF_STRING
        break
      }
      scanError = SCAN_ERROR_INVALID_CHARACTER
    }
    p++
  }

  return { pos: p, value: result, scanError }
}
