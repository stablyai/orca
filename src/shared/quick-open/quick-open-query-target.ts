import { isWindowsAbsolutePathLike } from '../file-access/cross-platform-path'
import { parseLineColumn } from '../file-links/file-link-location'
import { isQuickOpenQueryTooLarge } from './quick-open-path-search'

export type QuickOpenQueryTarget = { pathQuery: string; line?: number; column?: number }

export function parseQuickOpenQueryTarget(query: string): QuickOpenQueryTarget {
  if (isQuickOpenQueryTooLarge(query)) {
    return { pathQuery: query }
  }
  const trimmed = query.trim()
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

export function isQuickOpenHomePath(query: string): boolean {
  return (
    !isQuickOpenQueryTooLarge(query) &&
    !query.includes('\0') &&
    (query.startsWith('~/') || query.startsWith('~\\'))
  )
}

export function isQuickOpenDirectPath(query: string): boolean {
  return isQuickOpenAbsolutePath(query) || isQuickOpenHomePath(query)
}
