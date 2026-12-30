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

// Windows "Copy as path", `git status` and Markdown code put quotes around a whole path.
export function quickOpenPathText(query: string): string {
  return query.trim().replace(/^(["'`])(.+)\1$/, '$2')
}

export function parseQuickOpenQueryTarget(query: string): QuickOpenQueryTarget {
  if (isQuickOpenQueryTooLarge(query)) {
    return { pathQuery: query }
  }
  const trimmed = quickOpenPathText(query)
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
  return { pathQuery: match[1], line, ...(column === null ? {} : { column }) }
}

/** A query naming a listed file searches for that file, not a location in a shorter name. */
export function preferListedQuickOpenTarget(
  query: string,
  parsed: QuickOpenQueryTarget,
  files: readonly string[]
): QuickOpenQueryTarget {
  const typed = query.trim()
  const text = quickOpenPathText(query)
  const listedName = [...new Set([typed, text])].find(
    (name) => name !== parsed.pathQuery && namesListedFile(name, files)
  )
  return listedName === undefined ? parsed : { pathQuery: listedName }
}

/** `git diff` names the two sides of `src/cart.ts` `a/src/cart.ts` and `b/src/cart.ts`. */
export function findQuickOpenDiffTarget(
  query: string,
  typed: QuickOpenQueryTarget,
  files: readonly string[]
): QuickOpenQueryTarget | null {
  const text = quickOpenPathText(query)
  if (!/^[ab]\//.test(text)) {
    return null
  }
  const undiffed = text.slice(2)
  const target = files.includes(undiffed)
    ? { pathQuery: undiffed }
    : parseQuickOpenQueryTarget(undiffed)
  if (!files.includes(target.pathQuery)) {
    return null
  }
  // A real folder named `a` or `b`, also a nested one, comes first.
  const inFolder = `/${lowerQuickOpenText(typed.pathQuery)}`
  return getPreparedQuickOpenFiles(files).some(({ lowerPath }) =>
    `/${lowerPath}`.endsWith(inFolder)
  )
    ? null
    : target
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
