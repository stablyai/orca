/** Return limit + 1 for distances beyond the caller's nonnegative integer limit. */
export function levenshtein(a: string, b: string, limit = Infinity): number {
  if (Math.abs(a.length - b.length) > limit) {
    return limit + 1
  }
  if (b.length > a.length) {
    return levenshtein(b, a, limit)
  }
  let start = 0
  let m = a.length
  let n = b.length
  while (start < m && start < n && a.charCodeAt(start) === b.charCodeAt(start)) {
    start++
  }
  while (m > start && n > start && a.charCodeAt(m - 1) === b.charCodeAt(n - 1)) {
    m--
    n--
  }
  m -= start
  n -= start
  if (m === 0) {
    return n
  }
  if (n === 0) {
    return m
  }
  const row = new Uint32Array(n + 1)
  for (let j = 1; j <= n; j++) {
    row[j] = j
  }
  for (let i = 1; i <= m; i++) {
    const first = Math.max(1, i - limit)
    const last = Math.min(n, i + limit)
    let diagonal = row[first - 1]
    row[first - 1] = first === 1 ? i : limit + 1
    let minimum = i
    const unit = a.charCodeAt(start + i - 1)
    for (let j = first; j <= last; j++) {
      const above = row[j]
      const cost = unit === b.charCodeAt(start + j - 1) ? 0 : 1
      row[j] = Math.min(above + 1, row[j - 1] + 1, diagonal + cost)
      minimum = Math.min(minimum, row[j])
      diagonal = above
    }
    if (minimum > limit) {
      return limit + 1
    }
    if (last < n) {
      row[last + 1] = limit + 1
    }
  }
  return Math.min(row[n], limit + 1)
}
