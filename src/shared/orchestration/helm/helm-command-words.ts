/** One POSIX shell word: single-quoted, any ' closed, escaped and reopened. */
export function shellWord(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** A --set value as helm reads it: backslashes and commas escaped, so a value is never split. */
export function helmValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/,/g, '\\,')
}

/** Leaf paths of a value: objects become one entry per leaf. */
export function helmLeaves(path: string[], value: unknown): [string, unknown][] {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return Object.entries(value).flatMap(([key, child]) => helmLeaves([...path, key], child))
  }
  return [[path.join('.'), value]]
}

/** `--set`/`--set-string` flags for leaf values, each one shell word. */
export function renderHelmSets(entries: readonly [string, unknown][]): string[] {
  return entries.map(([path, value]) =>
    typeof value === 'string'
      ? `--set-string ${shellWord(`${path}=${helmValue(value)}`)}`
      : `--set ${shellWord(`${path}=${String(value)}`)}`
  )
}
