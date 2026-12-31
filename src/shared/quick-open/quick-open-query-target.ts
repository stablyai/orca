import { isWindowsAbsolutePathLike } from '../file-access/cross-platform-path'
import { LINE_HASH_FRAGMENT_SOURCE, parseLineColumn } from '../file-links/file-link-location'
import {
  getPreparedQuickOpenFiles,
  isQuickOpenQueryTooLarge,
  lowerQuickOpenText,
  rankQuickOpenFiles
} from './quick-open-path-search'

export type QuickOpenQueryTarget = { pathQuery: string; line?: number; column?: number }

// `path(3,5)` (tsc, C#), `path#L12` (GitHub) or `path:12-20` / `path:12:5-18:10`; a range opens at its first line.
const TOOL_LOCATION = new RegExp(
  String.raw`^(.*?\S)(?:\((\d+),(\d+)\)|#${LINE_HASH_FRAGMENT_SOURCE}|:(\d+)(?::(\d+))?-\d+(?::\d+)?):?$`
)

// Windows "Copy as path", git and Markdown can quote the whole query or just the path.
function unquotePath(text: string): string {
  return text.replace(/^(["'`])(.+)\1$/, '$2')
}

function queryPaths(
  typed: string,
  parsed?: QuickOpenQueryTarget
): { text: string; quotedPath?: string } {
  const text = unquotePath(typed)
  if (text !== typed || !/^["'`]/.test(typed)) {
    return { text }
  }
  // Keep the original location spelling for literal filename checks (including absolute paths).
  const target = parsed ?? parseQuickOpenQueryTarget(typed)
  const quotedPath = typed[0] + target.pathQuery + typed[0]
  return target.line !== undefined && typed.startsWith(quotedPath)
    ? { text: target.pathQuery + typed.slice(quotedPath.length), quotedPath }
    : { text }
}

export function quickOpenPathText(query: string): string {
  return queryPaths(query.trim()).text
}

export function parseQuickOpenQueryTarget(query: string): QuickOpenQueryTarget {
  if (isQuickOpenQueryTooLarge(query)) {
    return { pathQuery: query }
  }
  const typed = query.trim()
  const trimmed = unquotePath(typed)
  // Why `TOOL_LOCATION` first: `:12:5-18:10` also ends in `:10`, which the plain `:line` rule would split as a path + line 10.
  // Why `:?`: compilers print `path:line[:col]:` before their message, and that colon gets copied too.
  const match = TOOL_LOCATION.exec(trimmed) ?? /^(.*?):([0-9]+)(?::([0-9]+))?:?$/.exec(trimmed)
  // `C:12` may name a drive, but `a#L12` and `a(3,5)` can only name a file.
  const isDrive = /^[A-Za-z]:/.test(trimmed) && match?.[1].length === 1
  if (!match || !match[1] || isDrive || match[1].endsWith(':')) {
    return { pathQuery: trimmed }
  }
  const [lineDigits, columnDigits] = match.slice(2).filter((digits) => digits !== undefined)
  const { line, column } = parseLineColumn(lineDigits, columnDigits)
  if (line === null) {
    return { pathQuery: trimmed }
  }
  const pathQuery = trimmed === typed ? unquotePath(match[1]) : match[1]
  return { pathQuery, line, ...(column === null ? {} : { column }) }
}

/** A query naming a listed file searches for that file, not a location in a shorter name. */
export function preferListedQuickOpenTarget(
  query: string,
  parsed: QuickOpenQueryTarget,
  files: readonly string[],
  hostMatches: readonly string[] = []
): QuickOpenQueryTarget {
  const listings = [files, hostMatches]
  const typed = query.trim()
  const { text, quotedPath } = queryPaths(typed, parsed)
  // A real name with the quotes in it, also in a folder, comes first.
  if (typed !== text && listings.some((paths) => hasFileEndingInPath(typed, paths))) {
    return { pathQuery: typed }
  }
  if (quotedPath && listings.some((paths) => hasFileEndingInPath(quotedPath, paths))) {
    return { ...parsed, pathQuery: quotedPath }
  }
  return text !== parsed.pathQuery && listings.some((paths) => namesListedFile(text, paths))
    ? { pathQuery: text }
    : parsed
}

/** `git diff` names the two sides of `src/cart.ts` `a/src/cart.ts` and `b/src/cart.ts`. */
export function findQuickOpenDiffTarget(
  query: string,
  typed: QuickOpenQueryTarget,
  files: readonly string[],
  hostMatches: readonly string[] = []
): QuickOpenQueryTarget | null {
  const { text, quotedPath } = queryPaths(query.trim(), typed)
  if (!/^[ab]\//.test(text)) {
    return null
  }
  const listings = [files, hostMatches]
  const isListed = (path: string): boolean => listings.some((paths) => paths.includes(path))
  const undiffed = text.slice(2)
  // Re-parsing a path like '"b/notes:12":3' without its quotes moves :12 into the location.
  const target = isListed(undiffed)
    ? { pathQuery: undiffed }
    : quotedPath
      ? { ...typed, pathQuery: typed.pathQuery.slice(2) }
      : parseQuickOpenQueryTarget(undiffed)
  if (!isListed(target.pathQuery)) {
    return null
  }
  // A file ending in exactly the typed path is the one meant.
  return listings.some((paths) => hasFileEndingInPath(typed.pathQuery, paths)) ? null : target
}

function hasFileEndingInPath(path: string, files: readonly string[]): boolean {
  const lower = lowerQuickOpenText(path)
  const nested = `/${lower}`
  return getPreparedQuickOpenFiles(files).some(
    ({ lowerPath }) => lowerPath === lower || lowerPath.endsWith(nested)
  )
}

function namesListedFile(name: string, files: readonly string[]): boolean {
  if (files.includes(name)) {
    return true
  }
  const path = TOOL_LOCATION.exec(name)?.[1]
  return path !== undefined && hasFileMatchingLocation(name, name.slice(path.length), files)
}

/** Real names such as `notes#L12.md` hold location suffixes too. */
function hasFileMatchingLocation(
  query: string,
  location: string,
  files: readonly string[]
): boolean {
  const mark = /[#,:]/.exec(location)?.[0]
  if (!mark) {
    return false
  }
  // Few paths hold the mark, so ranking only those spares large listings a second full pass.
  const candidates = getPreparedQuickOpenFiles(files).filter(({ path }) => path.includes(mark))
  return rankQuickOpenFiles(query, candidates, 1).length > 0
}

export function isQuickOpenAbsolutePath(query: string): boolean {
  return (
    !isQuickOpenQueryTooLarge(query) &&
    !query.includes('\0') &&
    (query.startsWith('/') || isWindowsAbsolutePathLike(query))
  )
}
