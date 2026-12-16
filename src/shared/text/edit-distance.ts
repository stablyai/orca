export function levenshtein(a: string, b: string): number {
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
  if (n > m) {
    return levenshtein(b, a)
  }
  const row = new Uint32Array(n + 1)
  for (let j = 1; j <= n; j++) {
    row[j] = j
  }
  for (let i = 1; i <= m; i++) {
    let diagonal = row[0]
    row[0] = i
    const unit = a.charCodeAt(start + i - 1)
    for (let j = 1; j <= n; j++) {
      const above = row[j]
      const cost = unit === b.charCodeAt(start + j - 1) ? 0 : 1
      row[j] = Math.min(above + 1, row[j - 1] + 1, diagonal + cost)
      diagonal = above
    }
  }
  return row[n]
}
