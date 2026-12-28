import { isWindowsAbsolutePathLike } from '../file-access/cross-platform-path'
import { parseLineColumn, parseLineHashFragment } from '../file-links/file-link-location'
import { isQuickOpenQueryTooLarge } from './quick-open-path-search'

export type QuickOpenQueryTarget = { pathQuery: string; line?: number; column?: number }

export function parseQuickOpenQueryTarget(query: string): QuickOpenQueryTarget {
  if (isQuickOpenQueryTooLarge(query)) {
    return { pathQuery: query }
  }
  const trimmed = query.trim()
  const hashIndex = trimmed.lastIndexOf('#')
  // "Copy Line Path" and GitHub write the line as `#L12`.
  const hash = hashIndex > 0 ? parseLineHashFragment(trimmed.slice(hashIndex)) : null
  if (hash && hash.line !== null) {
    const { line, column } = hash
    return { pathQuery: trimmed.slice(0, hashIndex), line, ...(column === null ? {} : { column }) }
  }
  // Why `:?`: compilers print `path:line[:col]:` before their message, and that colon gets copied too.
  const match = /^(.*?):([0-9]+)(?::([0-9]+))?:?$/.exec(trimmed)
  if (!match || !match[1] || /^[A-Za-z]$/.test(match[1]) || match[1].endsWith(':')) {
    return { pathQuery: trimmed }
  }
  const { line, column } = parseLineColumn(match[2], match[3])
  if (line === null) {
    return { pathQuery: trimmed }
  }
  return { pathQuery: match[1], line, ...(column === null ? {} : { column }) }
}

/** A query naming a listed file exactly searches for that file, not a location in a shorter name. */
export function preferListedQuickOpenTarget(
  query: string,
  parsed: QuickOpenQueryTarget,
  files: readonly string[]
): QuickOpenQueryTarget {
  const trimmed = query.trim()
  return parsed.pathQuery !== trimmed && files.includes(trimmed) ? { pathQuery: trimmed } : parsed
}

export function isQuickOpenAbsolutePath(query: string): boolean {
  return (
    !isQuickOpenQueryTooLarge(query) &&
    !query.includes('\0') &&
    (query.startsWith('/') || isWindowsAbsolutePathLike(query))
  )
}
