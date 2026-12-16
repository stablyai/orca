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
  let previous = Array.from({ length: n + 1 }, (_, index) => index)
  let current = Array.from({ length: n + 1 }, () => 0)
  for (let i = 1; i <= m; i += 1) {
    current[0] = i
    for (let j = 1; j <= n; j += 1) {
      const cost = a.charCodeAt(start + i - 1) === b.charCodeAt(start + j - 1) ? 0 : 1
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost)
    }
    const swap = previous
    previous = current
    current = swap
  }
  return previous[n]
}
