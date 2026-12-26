/** Keeps alternative character positions without recursively retrying path prefixes. */
export function matchQuickOpenSeparatorAlternatives(
  query: string,
  path: string,
  boundaries: ReadonlySet<number> | undefined
): number | null {
  if (!boundaries?.size && !/[-_ ]/.test(path)) {
    return null
  }
  let previous = new Float64Array(path.length + 1).fill(Infinity)
  let current = new Float64Array(path.length + 1)
  previous[0] = 0
  for (let qi = 0; qi < query.length; qi++) {
    current.fill(Infinity)
    const separator = query[qi] === '-' || query[qi] === '_'
    let best = Infinity
    for (let ti = 0; ti < path.length; ti++) {
      if (ti > 0) {
        best = Math.min(best, previous[ti] - ti)
      }
      const actual = path[ti]
      const matches = separator
        ? actual === '-' || actual === '_' || actual === ' '
        : actual === query[qi]
      if (matches) {
        const prefix = Math.min(previous[0], best + ti)
        const boundary = ti > 0 && '/.-_'.includes(path[ti - 1]) ? 5 : 0
        current[ti + 1] = Math.min(current[ti + 1], prefix - boundary)
      }
      if (separator && ti > 0 && boundaries?.has(ti)) {
        current[ti] = Math.min(current[ti], previous[ti] + 2)
      }
    }
    ;[previous, current] = [current, previous]
  }
  const score = previous.reduce((best, value) => Math.min(best, value), Infinity)
  return Number.isFinite(score) ? score : null
}

/** Whether `filename` contains `query` with any of -, _ or space standing in for each separator. */
export function filenameContainsSeparatorVariant(filename: string, query: string): boolean {
  const startsWithSeparator = query[0] === '-' || query[0] === '_'
  const lastStart = filename.length - query.length
  for (let start = 0; start <= lastStart; start++) {
    if (!startsWithSeparator) {
      start = filename.indexOf(query[0], start)
      if (start === -1 || start > lastStart) {
        return false
      }
    }
    let offset = 0
    while (offset < query.length) {
      const expected = query[offset]
      const actual = filename[start + offset]
      if (
        expected !== actual &&
        !(
          (expected === '-' || expected === '_') &&
          (actual === '-' || actual === '_' || actual === ' ')
        )
      ) {
        break
      }
      offset++
    }
    if (offset === query.length) {
      return true
    }
  }
  return false
}

/**
 * Where `query` ends as a prefix of `filename` from `start` when `-`, `_` and ` ` after the first
 * matched character are skipped, past any trailing separators; -1 when it is not a prefix.
 * Walks indexes so no stripped copy is made.
 */
function separatorEquivalentPrefixEnd(filename: string, query: string, start: number): number {
  let qi = 0
  for (let fi = start; fi <= filename.length; fi++) {
    // charCodeAt is NaN at the end, so the last step always returns.
    const code = filename.charCodeAt(fi)
    if (qi > 0 && (code === 45 || code === 95 || code === 32)) {
      continue
    }
    if (qi === query.length) {
      return fi
    }
    if (code !== query.charCodeAt(qi)) {
      return -1
    }
    qi++
  }
  return -1
}

/** Skips one leading `.` unless the query starts with one, so `env` is exact for `.env`. */
function prefixStart(filename: string, query: string): number {
  return filename.charCodeAt(0) === 46 && query.charCodeAt(0) !== 46 ? 1 : 0
}

/** An exact filename or `query.ext` scores 100, any other filename prefix 50. */
function prefixBonusAt(filename: string, prefixEnd: number): number {
  return prefixEnd === filename.length ||
    (filename.charCodeAt(prefixEnd) === 46 && !filename.includes('.', prefixEnd + 1))
    ? 100
    : 50
}

export function filenamePrefixBonus(
  filename: string,
  query: string,
  queryWithoutSeparators: string | undefined
): number {
  const nameStart = prefixStart(filename, query)
  let prefixEnd = -1
  if (queryWithoutSeparators === undefined) {
    prefixEnd = filename.startsWith(query, nameStart) ? nameStart + query.length : -1
  } else if (queryWithoutSeparators !== '') {
    // A separator-only query gets no bonus, so literal separators rank above their substitutes.
    prefixEnd = separatorEquivalentPrefixEnd(filename, queryWithoutSeparators, nameStart)
  }
  return prefixEnd === -1 ? 0 : prefixBonusAt(filename, prefixEnd)
}

/** Ranks `default.ini` above `default.ini.example`, which tie on every other rule. */
export function pathEndBonus(query: string, lowerPath: string): number {
  const start = lowerPath.length - query.length
  const startsSegment = start === 0 || lowerPath.charCodeAt(start - 1) === 47
  return startsSegment && lowerPath.endsWith(query) ? 50 : 0
}

const isSeparator = (code: number): boolean => code === 45 || code === 95 || code === 32

/**
 * The prefix bonus of a filename that contains `query` with every `-` or `_` on a separator or a
 * camel-case boundary; null when it does not, so `set-` earns nothing from `setup`.
 */
export function separatorAlignedPrefixBonus(
  lowerPath: string,
  filename: string,
  query: string,
  boundaries: ReadonlySet<number> | undefined
): number | null {
  if (!boundaries && !filename.includes('_') && !filename.includes(' ') && !query.includes('_')) {
    return null
  }
  const pathOffset = lowerPath.length - filename.length - (lowerPath.endsWith('/') ? 1 : 0)
  const startsWithSeparator = isSeparator(query.charCodeAt(0))
  for (let start = 0; start < filename.length; start++) {
    if (!startsWithSeparator) {
      start = filename.indexOf(query[0], start)
      if (start === -1) {
        return null
      }
    }
    let end = start
    let qi = 0
    for (; qi < query.length; qi++) {
      const expected = query.charCodeAt(qi)
      const actual = filename.charCodeAt(end)
      if (actual === expected || (isSeparator(expected) && isSeparator(actual))) {
        end++
      } else if (!isSeparator(expected) || end === start || !boundaries?.has(pathOffset + end)) {
        break
      }
    }
    if (qi === query.length) {
      if (startsWithSeparator || start !== prefixStart(filename, query)) {
        return 0
      }
      while (isSeparator(filename.charCodeAt(end))) {
        end++
      }
      return prefixBonusAt(filename, end)
    }
  }
  return null
}
