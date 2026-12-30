import { expandComparatorToken, expandHyphen, stripBuildMetadata } from './semver-range-expand'
import { trimRangeClauseWhitespace } from './semver-range-trim'
import { SEMVER_MAX_LENGTH, SemVer, parseSemver, type SemVerRangeOptions } from './semver-version'

const OP_ANY = 0
const OP_EQ = 1
const OP_LT = 2
const OP_LTE = 3
const OP_GT = 4
const OP_GTE = 5

const MAX_RANGE_CACHE_SIZE = 256

const ASCII_SPACE = 32
const ASCII_LT = 60
const ASCII_EQ = 61
const ASCII_GT = 62

const SPACE_RE = /\s+/g

class RangeComparator {
  readonly op: number
  readonly semver: SemVer | null
  readonly value: string

  constructor(op: number, semver: SemVer | null, value: string) {
    this.op = op
    this.semver = semver
    this.value = value
  }

  test(version: SemVer): boolean {
    if (this.semver === null) {
      return true
    }
    const cmp = version.compare(this.semver)
    switch (this.op) {
      case OP_EQ:
        return cmp === 0
      case OP_LT:
        return cmp < 0
      case OP_LTE:
        return cmp <= 0
      case OP_GT:
        return cmp > 0
      case OP_GTE:
        return cmp >= 0
      default:
        return true
    }
  }
}

const COMP_ANY = new RangeComparator(OP_ANY, null, '')
const NULL_SEMVER = new SemVer('0.0.0-0', 0, 0, 0, [0], [])
const COMP_NULL = new RangeComparator(OP_LT, NULL_SEMVER, '<0.0.0-0')

function parseSingleComparator(raw: string): RangeComparator | null {
  const comp = raw.trim()
  if (comp.length === 0) {
    return COMP_ANY
  }
  let op = OP_EQ
  let opText = ''
  let pos = 0
  const c0 = comp.charCodeAt(0)
  if (c0 === ASCII_LT) {
    if (comp.length > 1 && comp.charCodeAt(1) === ASCII_EQ) {
      op = OP_LTE
      opText = '<='
      pos = 2
    } else {
      op = OP_LT
      opText = '<'
      pos = 1
    }
  } else if (c0 === ASCII_GT) {
    if (comp.length > 1 && comp.charCodeAt(1) === ASCII_EQ) {
      op = OP_GTE
      opText = '>='
      pos = 2
    } else {
      op = OP_GT
      opText = '>'
      pos = 1
    }
  } else if (c0 === ASCII_EQ) {
    op = OP_EQ
    opText = ''
    pos = 1
  }
  while (pos < comp.length && comp.charCodeAt(pos) === ASCII_SPACE) {
    pos++
  }
  const versionText = comp.slice(pos)
  if (versionText.length === 0) {
    return null
  }
  const semver = parseSemver(versionText)
  if (!semver) {
    return null
  }
  const canonical = `${opText}${semver.version}`
  if (canonical === '<0.0.0-0') {
    return COMP_NULL
  }
  return new RangeComparator(op, semver, canonical)
}

function isGteZeroToken(token: string, includePrerelease: boolean): boolean {
  return includePrerelease ? token === '>=0.0.0-0' : token === '>=0.0.0'
}

function parseRangeClause(clause: string, includePrerelease: boolean): RangeComparator[] | null {
  let normalized = stripBuildMetadata(clause)
  normalized = expandHyphen(normalized, includePrerelease)
  normalized = trimRangeClauseWhitespace(normalized)

  const parts = normalized.split(' ')
  const expanded: string[] = []
  for (let i = 0; i < parts.length; i++) {
    const piece = expandComparatorToken(parts[i], includePrerelease)
    if (piece.includes(' ')) {
      const sub = piece.split(' ')
      for (let k = 0; k < sub.length; k++) {
        expanded.push(sub[k])
      }
    } else {
      expanded.push(piece)
    }
  }

  const byValue = new Map<string, RangeComparator>()
  let hasNull = false
  for (let i = 0; i < expanded.length; i++) {
    const rawToken = expanded[i].trim()
    const token = isGteZeroToken(rawToken, includePrerelease) ? '' : rawToken
    const parsed = parseSingleComparator(token)
    if (!parsed) {
      return null
    }
    if (parsed === COMP_NULL) {
      hasNull = true
    } else if (!hasNull) {
      byValue.set(parsed.value, parsed)
    }
  }
  if (hasNull) {
    return [COMP_NULL]
  }
  if (byValue.size > 1 && byValue.has('')) {
    byValue.delete('')
  }
  return [...byValue.values()]
}

class CompiledSemVerRange {
  readonly set: readonly (readonly RangeComparator[])[]
  readonly includePrerelease: boolean
  readonly formatted: string

  constructor(set: readonly (readonly RangeComparator[])[], includePrerelease: boolean) {
    this.set = set
    this.includePrerelease = includePrerelease
    let formatted = ''
    for (let i = 0; i < set.length; i++) {
      if (i > 0) {
        formatted += '||'
      }
      const clause = set[i]
      for (let k = 0; k < clause.length; k++) {
        if (k > 0) {
          formatted += ' '
        }
        formatted += clause[k].value
      }
    }
    this.formatted = formatted
  }

  test(version: SemVer): boolean {
    for (let i = 0; i < this.set.length; i++) {
      if (testComparatorSet(this.set[i], version, this.includePrerelease)) {
        return true
      }
    }
    return false
  }
}

function testComparatorSet(
  comparators: readonly RangeComparator[],
  version: SemVer,
  includePrerelease: boolean
): boolean {
  for (let i = 0; i < comparators.length; i++) {
    if (!comparators[i].test(version)) {
      return false
    }
  }
  if (version.prerelease.length > 0 && !includePrerelease) {
    for (let i = 0; i < comparators.length; i++) {
      const allowed = comparators[i].semver
      if (
        allowed !== null &&
        allowed.prerelease.length > 0 &&
        allowed.major === version.major &&
        allowed.minor === version.minor &&
        allowed.patch === version.patch
      ) {
        return true
      }
    }
    return false
  }
  return true
}

const rangeCache = new Map<string, CompiledSemVerRange>()

function cacheRange(key: string, value: CompiledSemVerRange): void {
  if (rangeCache.size >= MAX_RANGE_CACHE_SIZE) {
    const oldest = rangeCache.keys().next()
    if (!oldest.done) {
      rangeCache.delete(oldest.value)
    }
  }
  rangeCache.set(key, value)
}

function compileSemverRange(range: string, includePrerelease: boolean): CompiledSemVerRange | null {
  const canCache = range.length <= SEMVER_MAX_LENGTH
  const cacheKey = canCache ? `${includePrerelease ? '1' : '0'}:${range}` : ''
  if (canCache) {
    const cached = rangeCache.get(cacheKey)
    if (cached !== undefined) {
      rangeCache.delete(cacheKey)
      rangeCache.set(cacheKey, cached)
      return cached
    }
  }

  const raw = range.trim().replace(SPACE_RE, ' ')
  const rawClauses = raw.split('||')
  let set: RangeComparator[][] = []
  for (let i = 0; i < rawClauses.length; i++) {
    const parsed = parseRangeClause(rawClauses[i].trim(), includePrerelease)
    if (!parsed) {
      return null
    }
    if (parsed.length > 0) {
      set.push(parsed)
    }
  }
  if (set.length === 0) {
    return null
  }

  if (set.length > 1) {
    const first = set[0]
    const nonNull = set.filter((clause) => clause[0] !== COMP_NULL)
    if (nonNull.length === 0) {
      set = [first]
    } else {
      set = nonNull
      if (set.length > 1) {
        for (let i = 0; i < set.length; i++) {
          if (set[i].length === 1 && set[i][0] === COMP_ANY) {
            set = [set[i]]
            break
          }
        }
      }
    }
  }

  const compiled = new CompiledSemVerRange(set, includePrerelease)
  if (canCache) {
    cacheRange(cacheKey, compiled)
  }
  return compiled
}

/** Returns the canonical range string (or `'*'` for match-all) if valid strict SemVer range, else null. */
export function validSemverRange(
  range: string | null | undefined,
  options?: SemVerRangeOptions
): string | null {
  if (typeof range !== 'string') {
    return null
  }
  const compiled = compileSemverRange(range, Boolean(options?.includePrerelease))
  if (!compiled) {
    return null
  }
  return compiled.formatted || '*'
}

/** Returns true if `version` satisfies strict SemVer `range`. */
export function satisfiesSemver(
  version: string | SemVer | null | undefined,
  range: string | null | undefined,
  options?: SemVerRangeOptions
): boolean {
  if (typeof range !== 'string') {
    return false
  }
  const parsedVersion = parseSemver(version)
  if (!parsedVersion) {
    return false
  }
  const compiled = compileSemverRange(range, Boolean(options?.includePrerelease))
  return compiled !== null && compiled.test(parsedVersion)
}
