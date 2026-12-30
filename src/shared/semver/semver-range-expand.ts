import { SEMVER_MAX_LENGTH } from './semver-version'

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
const ASCII_SPACE = 32

function isDigit(cc: number): boolean {
  return cc >= ASCII_ZERO && cc <= ASCII_NINE
}

function isIdentChar(cc: number): boolean {
  return (
    (cc >= ASCII_ZERO && cc <= ASCII_NINE) ||
    (cc >= ASCII_LOWER_A && cc <= ASCII_LOWER_Z) ||
    (cc >= ASCII_UPPER_A && cc <= ASCII_UPPER_Z) ||
    cc === ASCII_DASH
  )
}

function isWildcard(part: string | undefined): boolean {
  return !part || part === 'x' || part === 'X' || part === '*'
}

function invalidXRangeOrder(
  major: string | undefined,
  minor: string | undefined,
  patch: string | undefined
): boolean {
  return (
    (isWildcard(major) && !isWildcard(minor)) ||
    (isWildcard(minor) && Boolean(patch) && !isWildcard(patch))
  )
}

/** Strips `+build.meta` sequences (non-empty dot-separated `[a-zA-Z0-9-]+` segments) in linear time. */
export function stripBuildMetadata(text: string): string {
  if (!text.includes('+')) {
    return text
  }
  let out = ''
  let last = 0
  let i = 0
  const len = text.length
  while (i < len) {
    if (text.charCodeAt(i) !== ASCII_PLUS) {
      i++
      continue
    }
    let q = i + 1
    let segLen = 0
    while (q < len) {
      const cc = text.charCodeAt(q)
      if (isIdentChar(cc)) {
        segLen++
        q++
      } else if (
        cc === ASCII_DOT &&
        segLen > 0 &&
        q + 1 < len &&
        isIdentChar(text.charCodeAt(q + 1))
      ) {
        segLen = 0
        q++
      } else {
        break
      }
    }
    if (segLen > 0) {
      out += text.slice(last, i)
      i = q
      last = q
    } else {
      i++
    }
  }
  return last === 0 ? text : out + text.slice(last)
}

function isStrictPrereleaseText(text: string, start: number, end: number): boolean {
  if (start >= end) {
    return false
  }
  let segStart = start
  let allDigits = true
  for (let i = start; i <= end; i++) {
    if (i === end || text.charCodeAt(i) === ASCII_DOT) {
      const segLen = i - segStart
      if (segLen === 0) {
        return false
      }
      if (allDigits && segLen > 1 && text.charCodeAt(segStart) === ASCII_ZERO) {
        return false
      }
      segStart = i + 1
      allDigits = true
      continue
    }
    const cc = text.charCodeAt(i)
    if (!isIdentChar(cc)) {
      return false
    }
    if (allDigits && !isDigit(cc)) {
      allDigits = false
    }
  }
  return true
}

function isStrictXPart(text: string, start: number, end: number): boolean {
  const len = end - start
  if (len === 0) {
    return false
  }
  if (len === 1) {
    const cc = text.charCodeAt(start)
    return isDigit(cc) || cc === ASCII_LOWER_X || cc === ASCII_UPPER_X || cc === ASCII_STAR
  }
  if (len > SEMVER_MAX_LENGTH || text.charCodeAt(start) === ASCII_ZERO) {
    return false
  }
  for (let i = start; i < end; i++) {
    if (!isDigit(text.charCodeAt(i))) {
      return false
    }
  }
  return true
}

type ParsedXRange = {
  major: string
  minor: string | undefined
  patch: string | undefined
  prerelease: string
}

/** Parses strict `XRANGEPLAIN` (`[v=\s]*M(.m(.p(-pre)?)?)?`) in linear time without regex backtracking. */
function parseXRangePlain(text: string, start: number, end: number): ParsedXRange | null {
  let pos = start
  while (pos < end) {
    const cc = text.charCodeAt(pos)
    if (cc === ASCII_LOWER_V || cc === ASCII_EQ || cc === ASCII_SPACE) {
      pos++
    } else {
      break
    }
  }
  if (pos >= end) {
    return null
  }
  let dot1 = -1
  let dot2 = -1
  let dash = -1
  for (let i = pos; i < end; i++) {
    const cc = text.charCodeAt(i)
    if (cc === ASCII_DASH && dot2 !== -1 && dash === -1) {
      dash = i
      break
    }
    if (cc === ASCII_DOT) {
      if (dot1 === -1) {
        dot1 = i
      } else if (dot2 === -1) {
        dot2 = i
      } else {
        return null
      }
    }
  }

  const mEnd = dot1 === -1 ? end : dot1
  if (!isStrictXPart(text, pos, mEnd)) {
    return null
  }
  const major = text.slice(pos, mEnd)
  if (dot1 === -1) {
    return { major, minor: undefined, patch: undefined, prerelease: '' }
  }

  const minEnd = dot2 === -1 ? end : dot2
  if (!isStrictXPart(text, dot1 + 1, minEnd)) {
    return null
  }
  const minor = text.slice(dot1 + 1, minEnd)
  if (dot2 === -1) {
    return { major, minor, patch: undefined, prerelease: '' }
  }

  const pEnd = dash === -1 ? end : dash
  if (!isStrictXPart(text, dot2 + 1, pEnd)) {
    return null
  }
  const patch = text.slice(dot2 + 1, pEnd)
  if (dash === -1) {
    return { major, minor, patch, prerelease: '' }
  }
  if (!isStrictPrereleaseText(text, dash + 1, end)) {
    return null
  }
  return { major, minor, patch, prerelease: text.slice(dash + 1, end) }
}

export function expandHyphen(clause: string, includePrerelease: boolean): string {
  const sep = clause.indexOf(' - ')
  if (sep === -1 || clause.includes(' - ', sep + 3)) {
    return clause
  }
  // Match semver's safeRe[HYPHENRANGE]: strip at most one leading and one trailing space.
  const fromStart = clause.length > 0 && clause.charCodeAt(0) === ASCII_SPACE ? 1 : 0
  const toEnd =
    clause.length > sep + 3 && clause.charCodeAt(clause.length - 1) === ASCII_SPACE
      ? clause.length - 1
      : clause.length
  const fromRaw = clause.slice(fromStart, sep)
  const toRaw = clause.slice(sep + 3, toEnd)
  const f = parseXRangePlain(fromRaw, 0, fromRaw.length)
  const t = parseXRangePlain(toRaw, 0, toRaw.length)
  if (!f || !t) {
    return clause
  }

  const preSuffix = includePrerelease ? '-0' : ''
  let from: string
  if (isWildcard(f.major)) {
    from = ''
  } else if (isWildcard(f.minor)) {
    from = `>=${f.major}.0.0${preSuffix}`
  } else if (isWildcard(f.patch)) {
    from = `>=${f.major}.${f.minor}.0${preSuffix}`
  } else if (f.prerelease) {
    from = `>=${fromRaw}`
  } else {
    from = `>=${fromRaw}${preSuffix}`
  }

  let to: string
  if (isWildcard(t.major)) {
    to = ''
  } else if (isWildcard(t.minor)) {
    to = `<${Number(t.major) + 1}.0.0-0`
  } else if (isWildcard(t.patch)) {
    to = `<${t.major}.${Number(t.minor) + 1}.0-0`
  } else if (t.prerelease) {
    to = `<=${t.major}.${t.minor}.${t.patch}-${t.prerelease}`
  } else if (includePrerelease) {
    to = `<${t.major}.${t.minor}.${Number(t.patch) + 1}-0`
  } else {
    to = `<=${toRaw}`
  }

  return `${from} ${to}`.trim()
}

function expandCaret(comp: string, includePrerelease: boolean): string {
  if (comp.charCodeAt(0) !== ASCII_CARET) {
    return comp
  }
  const parsed = parseXRangePlain(comp, 1, comp.length)
  if (!parsed) {
    return comp
  }
  const { major: M, minor, patch, prerelease: pr } = parsed
  const z = includePrerelease ? '-0' : ''
  if (isWildcard(M)) {
    return ''
  }
  if (isWildcard(minor)) {
    return `>=${M}.0.0${z} <${Number(M) + 1}.0.0-0`
  }
  if (isWildcard(patch)) {
    return M === '0'
      ? `>=${M}.${minor}.0${z} <${M}.${Number(minor) + 1}.0-0`
      : `>=${M}.${minor}.0${z} <${Number(M) + 1}.0.0-0`
  }
  const low = pr ? `>=${M}.${minor}.${patch}-${pr}` : `>=${M}.${minor}.${patch}`
  if (M === '0') {
    return minor === '0'
      ? `${low} <${M}.${minor}.${Number(patch) + 1}-0`
      : `${low} <${M}.${Number(minor) + 1}.0-0`
  }
  return `${low} <${Number(M) + 1}.0.0-0`
}

function expandTilde(comp: string, includePrerelease: boolean): string {
  if (comp.charCodeAt(0) !== ASCII_TILDE) {
    return comp
  }
  const start = comp.length > 1 && comp.charCodeAt(1) === ASCII_GT ? 2 : 1
  const parsed = parseXRangePlain(comp, start, comp.length)
  if (!parsed) {
    return comp
  }
  const { major: M, minor, patch, prerelease: pr } = parsed
  const z = includePrerelease ? '-0' : ''
  if (isWildcard(M)) {
    return ''
  }
  if (isWildcard(minor)) {
    return `>=${M}.0.0${z} <${Number(M) + 1}.0.0-0`
  }
  if (isWildcard(patch)) {
    return `>=${M}.${minor}.0${z} <${M}.${Number(minor) + 1}.0-0`
  }
  const low = pr ? `>=${M}.${minor}.${patch}-${pr}` : `>=${M}.${minor}.${patch}`
  return `${low} <${M}.${Number(minor) + 1}.0-0`
}

function expandXRange(comp: string, includePrerelease: boolean): string {
  if (comp.length === 0) {
    return comp
  }
  let pos = 0
  let gtlt = ''
  const c0 = comp.charCodeAt(0)
  if (c0 === ASCII_LT || c0 === ASCII_GT) {
    if (comp.length > 1 && comp.charCodeAt(1) === ASCII_EQ) {
      gtlt = comp.slice(0, 2)
      pos = 2
    } else {
      gtlt = comp.slice(0, 1)
      pos = 1
    }
  } else if (c0 === ASCII_EQ) {
    gtlt = '='
    pos = 1
  }
  const parsed = parseXRangePlain(comp, pos, comp.length)
  if (!parsed) {
    return comp
  }
  let M = parsed.major
  let minor = parsed.minor
  let patch = parsed.patch
  if (invalidXRangeOrder(M, minor, patch)) {
    return comp
  }
  const xM = isWildcard(M)
  const xm = xM || isWildcard(minor)
  const xp = xm || isWildcard(patch)
  const anyX = xp

  if (gtlt === '=' && anyX) {
    gtlt = ''
  }
  let pr = includePrerelease ? '-0' : ''

  if (xM) {
    return gtlt === '>' || gtlt === '<' ? '<0.0.0-0' : '*'
  }
  if (gtlt && anyX) {
    if (xm) {
      minor = '0'
    }
    patch = '0'
    if (gtlt === '>') {
      gtlt = '>='
      if (xm) {
        M = String(Number(M) + 1)
        minor = '0'
      } else {
        minor = String(Number(minor) + 1)
      }
    } else if (gtlt === '<=') {
      gtlt = '<'
      if (xm) {
        M = String(Number(M) + 1)
      } else {
        minor = String(Number(minor) + 1)
      }
    }
    if (gtlt === '<') {
      pr = '-0'
    }
    return `${gtlt}${M}.${minor}.${patch}${pr}`
  }
  if (xm) {
    return `>=${M}.0.0${pr} <${Number(M) + 1}.0.0-0`
  }
  if (xp) {
    return `>=${M}.${minor}.0${pr} <${M}.${Number(minor) + 1}.0-0`
  }
  return comp
}

function stripStar(token: string): string {
  const starIdx = token.indexOf('*')
  if (starIdx === -1) {
    return token
  }
  let start = starIdx
  while (start > 0 && token.charCodeAt(start - 1) === ASCII_SPACE) {
    start--
  }
  if (start > 0 && token.charCodeAt(start - 1) === ASCII_EQ) {
    start--
  }
  if (
    start > 0 &&
    (token.charCodeAt(start - 1) === ASCII_LT || token.charCodeAt(start - 1) === ASCII_GT)
  ) {
    start--
  }
  return token.slice(0, start) + token.slice(starIdx + 1)
}

export function expandComparatorToken(token: string, includePrerelease: boolean): string {
  let out = stripBuildMetadata(token)
  if (out.includes('^')) {
    out = expandCaret(out.trim(), includePrerelease)
  }
  if (out.includes('~')) {
    out = expandTilde(out.trim(), includePrerelease)
  }
  if (out.includes(' ')) {
    const parts = out.split(' ')
    for (let i = 0; i < parts.length; i++) {
      parts[i] = expandXRange(parts[i], includePrerelease)
    }
    out = parts.join(' ')
  } else {
    out = expandXRange(out.trim(), includePrerelease)
  }
  return stripStar(out.trim())
}
