/** Both sets' members; returns `a` itself when `b` adds none, so a memo keeps its identity. */
export function unionSets<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): ReadonlySet<T> {
  return b.size === 0 ? a : new Set([...a, ...b])
}
