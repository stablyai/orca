// Unicode code-point character and anchor matchers for the Feishu/Lark group regex NFA.
import type { AnchorKind, CharClassItem, CharMatcher, ShorthandCode } from './lark-group-regex-ast'

function isLineTerminator(cp: number): boolean {
  return cp === 0x0a || cp === 0x0d || cp === 0x2028 || cp === 0x2029
}

function isAsciiWord(cp: number): boolean {
  return (
    (cp >= 0x30 && cp <= 0x39) ||
    (cp >= 0x41 && cp <= 0x5a) ||
    (cp >= 0x61 && cp <= 0x7a) ||
    cp === 0x5f
  )
}

function isWhitespace(cp: number): boolean {
  return (
    cp === 0x20 ||
    cp === 0x09 ||
    cp === 0x0a ||
    cp === 0x0d ||
    cp === 0x0c ||
    cp === 0x0b ||
    cp === 0xa0 ||
    cp === 0x1680 ||
    (cp >= 0x2000 && cp <= 0x200a) ||
    cp === 0x2028 ||
    cp === 0x2029 ||
    cp === 0x202f ||
    cp === 0x205f ||
    cp === 0x3000 ||
    cp === 0xfeff
  )
}

function lowerSingle(cp: number): number {
  if (cp >= 0x41 && cp <= 0x5a) {
    return cp + 0x20
  }
  if (cp < 0x80) {
    return cp
  }
  const lowered = String.fromCodePoint(cp).toLowerCase()
  return lowered.length === 1 || (lowered.length === 2 && lowered.codePointAt(0)! > 0xffff)
    ? lowered.codePointAt(0)!
    : cp
}

function upperSingle(cp: number): number {
  if (cp >= 0x61 && cp <= 0x7a) {
    return cp - 0x20
  }
  if (cp < 0x80) {
    return cp
  }
  const uppered = String.fromCodePoint(cp).toUpperCase()
  return uppered.length === 1 || (uppered.length === 2 && uppered.codePointAt(0)! > 0xffff)
    ? uppered.codePointAt(0)!
    : cp
}

/** Symmetric Unicode simple case fold matching ECMAScript /ui equivalence (excludes Turkish İ/ı). */
function canonicalFold(cp: number): number {
  if (cp >= 0x41 && cp <= 0x5a) {
    return cp + 0x20
  }
  if (cp < 0x80 || cp === 0x0130 || cp === 0x0131) {
    return cp
  }
  return lowerSingle(upperSingle(cp))
}

// Non-ASCII code points whose simple case fold maps to an ASCII/Greek lowercase outside their own block.
const SPECIAL_FOLD_PAIRS: readonly (readonly [number, number])[] = [
  [0x017f, 0x0073], // ſ -> s
  [0x03c2, 0x03c3], // ς -> σ
  [0x212a, 0x006b] // K -> k
]

function matchesShorthand(code: ShorthandCode, cp: number): boolean {
  switch (code) {
    case 'd':
      return cp >= 0x30 && cp <= 0x39
    case 'D':
      return !(cp >= 0x30 && cp <= 0x39)
    case 'w':
      return isAsciiWord(cp)
    case 'W':
      return !isAsciiWord(cp)
    case 's':
      return isWhitespace(cp)
    case 'S':
      return !isWhitespace(cp)
  }
}

function matchesClassItem(
  item: CharClassItem,
  cp: number,
  folded: number,
  upperFolded: number
): boolean {
  if (item.kind === 'shorthand') {
    return matchesShorthand(item.code, cp)
  }
  if (item.min === item.max) {
    return cp === item.min || folded === canonicalFold(item.min)
  }
  if (
    (cp >= item.min && cp <= item.max) ||
    (folded >= item.min && folded <= item.max) ||
    (upperFolded >= item.min && upperFolded <= item.max)
  ) {
    return true
  }
  for (const [specialCp, targetFold] of SPECIAL_FOLD_PAIRS) {
    if (specialCp >= item.min && specialCp <= item.max && folded === targetFold) {
      return true
    }
  }
  return false
}

export function matchesRegexChar(matcher: CharMatcher, cp: number): boolean {
  switch (matcher.kind) {
    case 'any':
      return !isLineTerminator(cp)
    case 'literal':
      return cp === matcher.cp || canonicalFold(cp) === canonicalFold(matcher.cp)
    case 'shorthand':
      return matchesShorthand(matcher.code, cp)
    case 'class': {
      const folded = canonicalFold(cp)
      const upperFolded = folded === 0x0130 || folded === 0x0131 ? folded : upperSingle(folded)
      const hit = matcher.items.some((item) => matchesClassItem(item, cp, folded, upperFolded))
      return matcher.negated ? !hit : hit
    }
  }
}

export function matchesRegexAnchor(
  anchor: AnchorKind,
  codePoints: readonly number[],
  pos: number,
  truncated: boolean,
  nextAfterTruncated?: number
): boolean {
  switch (anchor) {
    case 'start':
      return pos === 0
    case 'end':
      return pos === codePoints.length && !truncated
    case 'word_boundary': {
      const prev = pos > 0 ? isAsciiWord(codePoints[pos - 1]!) : false
      const nextCp = pos < codePoints.length ? codePoints[pos]! : nextAfterTruncated
      const next = nextCp !== undefined ? isAsciiWord(nextCp) : false
      return prev !== next
    }
    case 'non_word_boundary': {
      const prev = pos > 0 ? isAsciiWord(codePoints[pos - 1]!) : false
      const nextCp = pos < codePoints.length ? codePoints[pos]! : nextAfterTruncated
      const next = nextCp !== undefined ? isAsciiWord(nextCp) : false
      return prev === next
    }
  }
}
