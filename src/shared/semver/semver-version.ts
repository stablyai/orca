export const SEMVER_MAX_LENGTH = 256
const SEMVER_MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER

export type SemVerRangeOptions = {
  includePrerelease?: boolean
}

const ASCII_DASH = 45
const ASCII_DOT = 46
const ASCII_PLUS = 43
const ASCII_ZERO = 48
const ASCII_NINE = 57
const ASCII_UPPER_A = 65
const ASCII_UPPER_Z = 90
const ASCII_LOWER_A = 97
const ASCII_LOWER_V = 118
const ASCII_LOWER_Z = 122

function isDigitCode(cc: number): boolean {
  return cc >= ASCII_ZERO && cc <= ASCII_NINE
}

function isIdentCode(cc: number): boolean {
  return (
    (cc >= ASCII_ZERO && cc <= ASCII_NINE) ||
    (cc >= ASCII_LOWER_A && cc <= ASCII_LOWER_Z) ||
    (cc >= ASCII_UPPER_A && cc <= ASCII_UPPER_Z) ||
    cc === ASCII_DASH
  )
}

function isAllAsciiDigits(value: string): boolean {
  if (value.length === 0) {
    return false
  }
  for (let i = 0; i < value.length; i++) {
    if (!isDigitCode(value.charCodeAt(i))) {
      return false
    }
  }
  return true
}

function compareSemverIdentifiers(a: string | number, b: string | number): -1 | 0 | 1 {
  if (typeof a === 'number' && typeof b === 'number') {
    return a === b ? 0 : a < b ? -1 : 1
  }
  const aNum = typeof a === 'number' || isAllAsciiDigits(a)
  const bNum = typeof b === 'number' || isAllAsciiDigits(b)
  if (aNum && bNum) {
    const na = typeof a === 'number' ? a : Number(a)
    const nb = typeof b === 'number' ? b : Number(b)
    return na === nb ? 0 : na < nb ? -1 : 1
  }
  if (a === b) {
    return 0
  }
  if (aNum && !bNum) {
    return -1
  }
  if (bNum && !aNum) {
    return 1
  }
  return a < b ? -1 : 1
}

type NumericScan = { value: number; next: number }

function scanStrictNumericComponent(
  text: string,
  start: number,
  len: number,
  out: NumericScan
): boolean {
  if (start >= len) {
    return false
  }
  const first = text.charCodeAt(start)
  if (!isDigitCode(first)) {
    return false
  }
  if (first === ASCII_ZERO) {
    if (start + 1 < len && isDigitCode(text.charCodeAt(start + 1))) {
      return false
    }
    out.value = 0
    out.next = start + 1
    return true
  }
  let q = start + 1
  let num = first - ASCII_ZERO
  while (q < len) {
    const cc = text.charCodeAt(q)
    if (!isDigitCode(cc)) {
      break
    }
    num = num * 10 + (cc - ASCII_ZERO)
    if (num > SEMVER_MAX_SAFE_INTEGER) {
      return false
    }
    q++
  }
  out.value = num
  out.next = q
  return true
}

function parsePrerelease(text: string, start: number, end: number): (string | number)[] | null {
  if (start >= end) {
    return null
  }
  const result: (string | number)[] = []
  let segStart = start
  let allDigits = true
  for (let i = start; i <= end; i++) {
    if (i === end || text.charCodeAt(i) === ASCII_DOT) {
      const segLen = i - segStart
      if (segLen === 0) {
        return null
      }
      if (allDigits) {
        if (segLen > 1 && text.charCodeAt(segStart) === ASCII_ZERO) {
          return null
        }
        const slice = text.slice(segStart, i)
        const num = Number(slice)
        // Strict `<` matches node-semver: MAX_SAFE_INTEGER itself stays a string identifier.
        result.push(num >= 0 && num < SEMVER_MAX_SAFE_INTEGER ? num : slice)
      } else {
        result.push(text.slice(segStart, i))
      }
      segStart = i + 1
      allDigits = true
      continue
    }
    const cc = text.charCodeAt(i)
    if (!isIdentCode(cc)) {
      return null
    }
    if (allDigits && !isDigitCode(cc)) {
      allDigits = false
    }
  }
  return result
}

function parseBuild(text: string, start: number, end: number): string[] | null {
  if (start >= end) {
    return null
  }
  const result: string[] = []
  let segStart = start
  for (let i = start; i <= end; i++) {
    if (i === end || text.charCodeAt(i) === ASCII_DOT) {
      if (i === segStart) {
        return null
      }
      result.push(text.slice(segStart, i))
      segStart = i + 1
      continue
    }
    if (!isIdentCode(text.charCodeAt(i))) {
      return null
    }
  }
  return result
}

/** Monomorphic strict SemVer 2.0.0 version value matching `semver@7.8.6` strict mode. */
export class SemVer {
  readonly raw: string
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly prerelease: readonly (string | number)[]
  readonly build: readonly string[]
  readonly version: string

  constructor(
    raw: string,
    major: number,
    minor: number,
    patch: number,
    prerelease: readonly (string | number)[],
    build: readonly string[]
  ) {
    this.raw = raw
    this.major = major
    this.minor = minor
    this.patch = patch
    this.prerelease = prerelease
    this.build = build
    this.version =
      prerelease.length > 0
        ? `${major}.${minor}.${patch}-${prerelease.join('.')}`
        : `${major}.${minor}.${patch}`
  }

  toString(): string {
    return this.version
  }

  compareMain(other: SemVer): -1 | 0 | 1 {
    if (this.major !== other.major) {
      return this.major < other.major ? -1 : 1
    }
    if (this.minor !== other.minor) {
      return this.minor < other.minor ? -1 : 1
    }
    if (this.patch !== other.patch) {
      return this.patch < other.patch ? -1 : 1
    }
    return 0
  }

  comparePre(other: SemVer): -1 | 0 | 1 {
    const aPre = this.prerelease
    const bPre = other.prerelease
    if (aPre.length > 0 && bPre.length === 0) {
      return -1
    }
    if (aPre.length === 0 && bPre.length > 0) {
      return 1
    }
    if (aPre.length === 0 && bPre.length === 0) {
      return 0
    }
    const maxLen = Math.max(aPre.length, bPre.length)
    for (let i = 0; i < maxLen; i++) {
      if (i >= bPre.length) {
        return 1
      }
      if (i >= aPre.length) {
        return -1
      }
      if (aPre[i] !== bPre[i]) {
        return compareSemverIdentifiers(aPre[i], bPre[i])
      }
    }
    return 0
  }

  compare(other: SemVer | string): -1 | 0 | 1 {
    if (typeof other === 'string') {
      if (other === this.version) {
        return 0
      }
      const parsed = parseSemver(other)
      if (!parsed) {
        throw new TypeError(`Invalid Version: ${other}`)
      }
      return this.compare(parsed)
    }
    if (other.version === this.version) {
      return 0
    }
    const mainCmp = this.compareMain(other)
    return mainCmp !== 0 ? mainCmp : this.comparePre(other)
  }
}

const EMPTY_PRE: readonly (string | number)[] = []
const EMPTY_BUILD: readonly string[] = []
const componentScan: NumericScan = { value: 0, next: 0 }

/** Parses a strict SemVer string (`v?X.Y.Z[-pre][+build]`, max 256 chars) or returns null. */
export function parseSemver(version: string | SemVer | null | undefined): SemVer | null {
  if (version instanceof SemVer) {
    return version
  }
  if (typeof version !== 'string' || version.length > SEMVER_MAX_LENGTH) {
    return null
  }
  const trimmed = version.trim()
  const len = trimmed.length
  if (len === 0) {
    return null
  }
  let pos = trimmed.charCodeAt(0) === ASCII_LOWER_V ? 1 : 0

  if (!scanStrictNumericComponent(trimmed, pos, len, componentScan)) {
    return null
  }
  const major = componentScan.value
  pos = componentScan.next
  if (pos >= len || trimmed.charCodeAt(pos) !== ASCII_DOT) {
    return null
  }
  pos++

  if (!scanStrictNumericComponent(trimmed, pos, len, componentScan)) {
    return null
  }
  const minor = componentScan.value
  pos = componentScan.next
  if (pos >= len || trimmed.charCodeAt(pos) !== ASCII_DOT) {
    return null
  }
  pos++

  if (!scanStrictNumericComponent(trimmed, pos, len, componentScan)) {
    return null
  }
  const patch = componentScan.value
  pos = componentScan.next

  let prerelease: readonly (string | number)[] = EMPTY_PRE
  let build: readonly string[] = EMPTY_BUILD

  if (pos < len) {
    const sep = trimmed.charCodeAt(pos)
    if (sep === ASCII_DASH) {
      const plusIndex = trimmed.indexOf('+', pos + 1)
      const preEnd = plusIndex === -1 ? len : plusIndex
      const parsedPre = parsePrerelease(trimmed, pos + 1, preEnd)
      if (!parsedPre) {
        return null
      }
      prerelease = parsedPre
      if (plusIndex !== -1) {
        const parsedBuild = parseBuild(trimmed, plusIndex + 1, len)
        if (!parsedBuild) {
          return null
        }
        build = parsedBuild
      }
    } else if (sep === ASCII_PLUS) {
      const parsedBuild = parseBuild(trimmed, pos + 1, len)
      if (!parsedBuild) {
        return null
      }
      build = parsedBuild
    } else {
      return null
    }
  }

  return new SemVer(version, major, minor, patch, prerelease, build)
}

/** Returns the canonical `major.minor.patch[-pre]` string if `version` is strict SemVer, else null. */
export function validSemver(version: string | SemVer | null | undefined): string | null {
  return parseSemver(version)?.version ?? null
}
