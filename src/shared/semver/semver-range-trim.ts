import { SEMVER_MAX_LENGTH } from './semver-version'

const MAX_SAFE_BUILD_LENGTH = SEMVER_MAX_LENGTH - 6

const ASCII_SPACE = 32
const ASCII_STAR = 42
const ASCII_PLUS = 43
const ASCII_DASH = 45
const ASCII_DOT = 46
const ASCII_ZERO = 48
const ASCII_NINE = 57
const ASCII_LT = 60
const ASCII_EQ = 61
const ASCII_GT = 62
const ASCII_UPPER_A = 65
const ASCII_UPPER_X = 88
const ASCII_UPPER_Z = 90
const ASCII_CARET = 94
const ASCII_LOWER_A = 97
const ASCII_LOWER_V = 118
const ASCII_LOWER_X = 120
const ASCII_LOWER_Z = 122
const ASCII_TILDE = 126

type DigitRunCache = {
  start: number
  end: number
  previousStart: number
  previousEnd: number
}

function isDigit(cc: number): boolean {
  return cc >= ASCII_ZERO && cc <= ASCII_NINE
}

function isLetter(cc: number): boolean {
  return (
    (cc >= ASCII_LOWER_A && cc <= ASCII_LOWER_Z) || (cc >= ASCII_UPPER_A && cc <= ASCII_UPPER_Z)
  )
}

function isIdentifierChar(cc: number): boolean {
  return isDigit(cc) || isLetter(cc) || cc === ASCII_DASH
}

function isVersionPrefix(cc: number): boolean {
  return cc === ASCII_LOWER_V || cc === ASCII_EQ || cc === ASCII_SPACE
}

function isVersionStart(cc: number): boolean {
  return isDigit(cc) || cc === ASCII_LOWER_X || cc === ASCII_UPPER_X || cc === ASCII_STAR
}

function findDigitsEnd(range: string, start: number, limit: number, runs: DigitRunCache): number {
  const len = range.length
  if (start >= len || !isDigit(range.charCodeAt(start))) {
    return start
  }
  if (start >= runs.start && start < runs.end) {
    return Math.min(start + limit, runs.end)
  }
  if (start >= runs.previousStart && start < runs.previousEnd) {
    return Math.min(start + limit, runs.previousEnd)
  }
  let end = start + 1
  while (end < len && isDigit(range.charCodeAt(end))) {
    end++
  }
  runs.previousStart = runs.start
  runs.previousEnd = runs.end
  runs.start = start
  runs.end = end
  return Math.min(start + limit, end)
}

function findVersionNumberEnd(
  range: string,
  start: number,
  loose: boolean,
  runs: DigitRunCache
): number {
  if (!loose && start < range.length && range.charCodeAt(start) === ASCII_ZERO) {
    return start + 1
  }
  return findDigitsEnd(range, start, loose ? SEMVER_MAX_LENGTH : SEMVER_MAX_LENGTH + 1, runs)
}

function findPrereleaseIdEnd(
  range: string,
  start: number,
  loose: boolean,
  runs: DigitRunCache
): number {
  const digitsEnd = findDigitsEnd(range, start, SEMVER_MAX_LENGTH, runs)
  const len = range.length
  if (digitsEnd < len) {
    const cc = range.charCodeAt(digitsEnd)
    if (isLetter(cc) || cc === ASCII_DASH) {
      let end = digitsEnd + 1
      const limit = Math.min(len, end + MAX_SAFE_BUILD_LENGTH)
      while (end < limit && isIdentifierChar(range.charCodeAt(end))) {
        end++
      }
      return end
    }
  }
  return findVersionNumberEnd(range, start, loose, runs)
}

function findPrereleaseEnd(
  range: string,
  start: number,
  loose: boolean,
  runs: DigitRunCache
): number {
  const len = range.length
  const hyphen = start < len && range.charCodeAt(start) === ASCII_DASH
  if (!loose && !hyphen) {
    return start
  }
  const idStart = start + (hyphen ? 1 : 0)
  let end = findPrereleaseIdEnd(range, idStart, loose, runs)
  if (end === idStart) {
    if (!loose || !hyphen) {
      return start
    }
    end = findPrereleaseIdEnd(range, start, loose, runs)
  }
  while (end < len && range.charCodeAt(end) === ASCII_DOT) {
    const next = findPrereleaseIdEnd(range, end + 1, loose, runs)
    if (next === end + 1) {
      break
    }
    end = next
  }
  return end
}

function findBuildIdEnd(range: string, start: number): number {
  const limit = Math.min(range.length, start + MAX_SAFE_BUILD_LENGTH)
  let end = start
  while (end < limit && isIdentifierChar(range.charCodeAt(end))) {
    end++
  }
  return end
}

function findBuildEnd(range: string, start: number): number {
  const len = range.length
  if (start >= len || range.charCodeAt(start) !== ASCII_PLUS) {
    return start
  }
  let end = findBuildIdEnd(range, start + 1)
  if (end === start + 1) {
    return start
  }
  while (end < len && range.charCodeAt(end) === ASCII_DOT) {
    const next = findBuildIdEnd(range, end + 1)
    if (next === end + 1) {
      break
    }
    end = next
  }
  return end
}

function findLooseFullVersionEnd(range: string, start: number, runs: DigitRunCache): number {
  const len = range.length
  let end = start
  for (let component = 0; component < 3; component++) {
    const next = findVersionNumberEnd(range, end, true, runs)
    if (next === end) {
      return start
    }
    end = next
    if (component < 2) {
      if (end >= len || range.charCodeAt(end) !== ASCII_DOT) {
        return start
      }
      end++
    }
  }
  const prereleaseEnd = findPrereleaseEnd(range, end, true, runs)
  return findBuildEnd(range, prereleaseEnd)
}

function findPartialComponentEnd(range: string, start: number, runs: DigitRunCache): number {
  if (start >= range.length) {
    return start
  }
  const cc = range.charCodeAt(start)
  if (isDigit(cc)) {
    return findVersionNumberEnd(range, start, false, runs)
  }
  return isVersionStart(cc) ? start + 1 : start
}

function findPartialVersionEnd(range: string, start: number, runs: DigitRunCache): number {
  const len = range.length
  let end = findPartialComponentEnd(range, start, runs)
  for (let component = 0; component < 2; component++) {
    if (end >= len || range.charCodeAt(end) !== ASCII_DOT) {
      return end
    }
    const next = findPartialComponentEnd(range, end + 1, runs)
    if (next === end + 1) {
      return end
    }
    end = next
  }
  const prereleaseEnd = findPrereleaseEnd(range, end, false, runs)
  return findBuildEnd(range, prereleaseEnd)
}

function findRemovableSpace(range: string, matchStart: number): number {
  const len = range.length
  let pos = matchStart
  if (pos < len && range.charCodeAt(pos) === ASCII_SPACE) {
    pos++
  }
  if (pos < len && (range.charCodeAt(pos) === ASCII_LT || range.charCodeAt(pos) === ASCII_GT)) {
    pos++
  }
  if (pos < len && range.charCodeAt(pos) === ASCII_EQ) {
    pos++
  }
  return pos < len && range.charCodeAt(pos) === ASCII_SPACE ? pos : -1
}

/** Linear-time port of semver@7.8.6's comparator whitespace trimmer without its 64 KB lookup table. */
function trimComparatorWhitespace(range: string): string {
  const len = range.length
  let result = ''
  let copyFrom = 0
  let cursor = 0
  const digitRuns: DigitRunCache = { start: -1, end: -1, previousStart: -1, previousEnd: -1 }

  while (cursor < len) {
    const matchStart = cursor
    const cc = range.charCodeAt(cursor)
    if (cc === ASCII_LT || cc === ASCII_GT) {
      cursor++
    } else if (!isVersionPrefix(cc) && !isVersionStart(cc)) {
      cursor++
      continue
    }

    while (cursor < len && isVersionPrefix(range.charCodeAt(cursor))) {
      cursor++
    }
    if (cursor >= len || !isVersionStart(range.charCodeAt(cursor))) {
      continue
    }

    const spacePos = findRemovableSpace(range, matchStart)
    if (spacePos !== -1) {
      result += range.slice(copyFrom, spacePos)
      copyFrom = spacePos + 1
    }

    const fullEnd = findLooseFullVersionEnd(range, cursor, digitRuns)
    cursor = fullEnd !== cursor ? fullEnd : findPartialVersionEnd(range, cursor, digitRuns)
  }

  return copyFrom === 0 ? range : result + range.slice(copyFrom)
}

function trimTildeWhitespace(range: string): string {
  if (!range.includes('~')) {
    return range
  }
  const len = range.length
  let out = ''
  let copyFrom = 0
  let i = 0
  while (i < len) {
    if (range.charCodeAt(i) === ASCII_TILDE) {
      const opEnd = i + 1 < len && range.charCodeAt(i + 1) === ASCII_GT ? i + 2 : i + 1
      if (opEnd < len && range.charCodeAt(opEnd) === ASCII_SPACE) {
        out += `${range.slice(copyFrom, i)}~`
        copyFrom = opEnd + 1
        i = copyFrom
        continue
      }
      i = opEnd
      continue
    }
    i++
  }
  return copyFrom === 0 ? range : out + range.slice(copyFrom)
}

function trimCaretWhitespace(range: string): string {
  if (!range.includes('^')) {
    return range
  }
  const len = range.length
  let out = ''
  let copyFrom = 0
  let i = 0
  while (i < len) {
    if (
      range.charCodeAt(i) === ASCII_CARET &&
      i + 1 < len &&
      range.charCodeAt(i + 1) === ASCII_SPACE
    ) {
      out += `${range.slice(copyFrom, i)}^`
      copyFrom = i + 2
      i = copyFrom
      continue
    }
    i++
  }
  return copyFrom === 0 ? range : out + range.slice(copyFrom)
}

/** Runs semver@7.8.6's 3 whitespace-trim passes in exact order: comparators, tildes, carets. */
export function trimRangeClauseWhitespace(clause: string): string {
  return trimCaretWhitespace(trimTildeWhitespace(trimComparatorWhitespace(clause)))
}
