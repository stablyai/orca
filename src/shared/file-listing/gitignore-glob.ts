const GLOB_STAR = Symbol('glob-star')
const ANY_CHAR = Symbol('any-char')
// One bit per byte value: patterns and names are UTF-8 bytes by the time they reach the matcher.
type CharClassToken = { negated: boolean; members: Uint32Array }
type GlobToken = string | CharClassToken | typeof GLOB_STAR | typeof ANY_CHAR
// null marks a segment with a bad bracket or trailing backslash: it matches nothing.
export type GlobSegment = string | GlobToken[] | null

const encoder = new TextEncoder()
const NON_ASCII = /[\u0080-\uffff]/

// Why: git's wildmatch compares UTF-8 bytes, so `?` and `[é]` each match one byte of `é`. Patterns
// and names must both pass through here once before compiling or matching; ASCII is unchanged.
export function toWildmatchBytes(text: string): string {
  if (!NON_ASCII.test(text)) {
    return text
  }
  let bytes = ''
  for (const byte of encoder.encode(text)) {
    bytes += String.fromCharCode(byte)
  }
  return bytes
}

// Inclusive range pairs, ASCII-only like git's locale-independent ctype table.
const POSIX_CHAR_CLASSES = new Map<string, string>([
  ['alnum', '09AZaz'],
  ['alpha', 'AZaz'],
  ['blank', '\t\t  '],
  ['cntrl', '\x00\x1f\x7f\x7f'],
  ['digit', '09'],
  ['graph', '!~'],
  ['lower', 'az'],
  ['print', ' ~'],
  ['punct', '!/:@[`{~'],
  ['space', '\t\n\r\r  '],
  ['upper', 'AZ'],
  ['xdigit', '09AFaf']
])

function addRange(members: Uint32Array, start: string, end: string): void {
  const endCode = end.charCodeAt(0)
  // A reversed range matches nothing in git. Filling a word at a time caps a range at 8 writes.
  for (let code = start.charCodeAt(0); code <= endCode; code = (code | 31) + 1) {
    const last = Math.min(endCode, code | 31)
    members[code >> 5] |= (-1 << (code & 31)) & (-1 >>> (31 - (last & 31)))
  }
}

/** Mirrors git's wildmatch bracket parsing. Returns null where git aborts the whole pattern. */
function compileCharClass(
  pattern: string,
  openIndex: number
): { closeIndex: number; token: CharClassToken } | null {
  let index = openIndex + 1
  const negated = pattern[index] === '!' || pattern[index] === '^'
  if (negated) {
    index++
  }
  const members = new Uint32Array(8)
  // A range starts from the previous literal member; ranges and named classes reset it.
  let rangeStart: string | undefined
  // Why: remembering the first ']' after a '[:' keeps runs of unclosed '[:' linear instead of quadratic.
  let nameEnd = -1
  // A ']' right after '[' or its negation is a member, so the close check runs after each member.
  do {
    let member = pattern[index]
    if (member === undefined) {
      return null
    }
    if (member === '\\') {
      member = pattern[++index]
      if (member === undefined) {
        return null
      }
    } else if (
      member === '-' &&
      rangeStart !== undefined &&
      pattern[index + 1] !== undefined &&
      pattern[index + 1] !== ']'
    ) {
      let end = pattern[++index]
      if (end === '\\') {
        end = pattern[++index]
        if (end === undefined) {
          return null
        }
      }
      addRange(members, rangeStart, end)
      rangeStart = undefined
      index++
      continue
    } else if (member === '[' && pattern[index + 1] === ':') {
      if (nameEnd < index + 2) {
        nameEnd = pattern.indexOf(']', index + 2)
      }
      if (nameEnd === -1) {
        return null
      }
      if (nameEnd > index + 2 && pattern[nameEnd - 1] === ':') {
        const posixRanges = POSIX_CHAR_CLASSES.get(pattern.slice(index + 2, nameEnd - 1))
        if (posixRanges === undefined) {
          return null
        }
        for (let rangeIndex = 0; rangeIndex < posixRanges.length; rangeIndex += 2) {
          addRange(members, posixRanges[rangeIndex], posixRanges[rangeIndex + 1])
        }
        rangeStart = undefined
        index = nameEnd + 1
        continue
      }
    }
    addRange(members, member, member)
    rangeStart = member
    index++
  } while (pattern[index] !== ']')
  return { closeIndex: index, token: { negated, members } }
}

function charClassMatches(token: CharClassToken, char: string): boolean {
  const code = char.charCodeAt(0)
  return (((token.members[code >> 5] >>> (code & 31)) & 1) === 1) !== token.negated
}

export function compileGlobSegment(pattern: string): GlobSegment {
  if (!/[*?[\\]/.test(pattern)) {
    return pattern
  }
  const tokens: GlobToken[] = []
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index]
    if (char === '*') {
      tokens.push(GLOB_STAR)
    } else if (char === '?') {
      tokens.push(ANY_CHAR)
    } else if (char === '[') {
      const charClass = compileCharClass(pattern, index)
      if (!charClass) {
        return null
      }
      tokens.push(charClass.token)
      index = charClass.closeIndex
    } else if (char === '\\') {
      if (++index === pattern.length) {
        return null
      }
      tokens.push(pattern[index])
    } else {
      tokens.push(char)
    }
  }
  return tokens
}

function tokenMatches(token: Exclude<GlobToken, typeof GLOB_STAR>, char: string): boolean {
  if (typeof token === 'string') {
    return token === char
  }
  return token === ANY_CHAR || charClassMatches(token, char)
}

// Values are single path segments (readdir names), so they never contain '/'.
export function globSegmentMatches(segment: GlobSegment, value: string): boolean {
  if (typeof segment === 'string') {
    return segment === value
  }
  if (segment === null) {
    return false
  }
  let tokenIndex = 0
  let valueIndex = 0
  let starIndex = -1
  let starMatchIndex = 0
  // Every non-star token consumes one char, so retrying only the latest star stays polynomial.
  while (valueIndex < value.length) {
    const token = segment[tokenIndex]
    const char = value[valueIndex]
    if (token === GLOB_STAR) {
      starIndex = tokenIndex++
      starMatchIndex = valueIndex
    } else if (token !== undefined && tokenMatches(token, char)) {
      tokenIndex++
      valueIndex++
    } else if (starIndex !== -1) {
      tokenIndex = starIndex + 1
      valueIndex = ++starMatchIndex
    } else {
      return false
    }
  }
  while (segment[tokenIndex] === GLOB_STAR) {
    tokenIndex++
  }
  return tokenIndex === segment.length
}

export function pathSegmentsMatch(
  patternSegments: GlobSegment[],
  candidateSegments: string[],
  memoize: boolean
): boolean {
  const memoStride = candidateSegments.length + 1
  // Memoize only patterns that can revisit a pair; ordinary walks cost less than a table.
  const visited = memoize ? new Map<number, boolean>() : undefined
  const matchFrom = (patternIndex: number, candidateIndex: number): boolean => {
    if (patternIndex >= patternSegments.length) {
      return candidateIndex >= candidateSegments.length
    }
    // A trailing ** needs at least one segment: `dir/**` matches inside `dir`, not `dir` itself.
    if (patternIndex === patternSegments.length - 1 && patternSegments[patternIndex] === '**') {
      return candidateIndex < candidateSegments.length
    }
    const memoKey = patternIndex * memoStride + candidateIndex
    const memoized = visited?.get(memoKey)
    if (memoized !== undefined) {
      return memoized
    }
    const pattern = patternSegments[patternIndex]
    const matched =
      pattern === '**'
        ? matchFrom(patternIndex + 1, candidateIndex) ||
          (candidateIndex < candidateSegments.length && matchFrom(patternIndex, candidateIndex + 1))
        : candidateIndex < candidateSegments.length &&
          globSegmentMatches(pattern, candidateSegments[candidateIndex] ?? '') &&
          matchFrom(patternIndex + 1, candidateIndex + 1)
    visited?.set(memoKey, matched)
    return matched
  }
  return matchFrom(0, 0)
}

export function compilePathSegments(pattern: string): GlobSegment[] {
  const segments: GlobSegment[] = []
  for (const segment of pattern.split('/')) {
    // Consecutive ** matches are equivalent; collapse them to bound adversarial path branching.
    if (segment === '**') {
      if (segments.at(-1) !== '**') {
        segments.push(segment)
      }
      continue
    }
    segments.push(compileGlobSegment(segment))
  }
  return segments
}
