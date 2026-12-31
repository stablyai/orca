/** Share pure rg/git-grep construction and parsing across main/SSH relay so result handling cannot drift.
 * Callers own process execution and transport-specific path translation. */
import {
  parseRipgrepMatchJson,
  type RipgrepMatchMessage
} from '../ripgrep/ripgrep-dense-match-json'
import { normalizeSearchResult } from './search-match-count'
import { createMatchLineLocator } from './match-line-locator'
import { escapeRegex } from '../text/regex-escaping'
import type { SearchFileResult, SearchOptions, SearchResult } from './code-search-types'
import { pushSearchMatch, sortedSearchFiles } from './text-search-match-accumulator'
import { toRgExcludeGlobs, toRgIncludeGlobs } from './text-search-glob-patterns'
import {
  joinSearchRoot,
  normalizeRelativePath,
  relativeToSearchRoot,
  resolveSearchResultPath
} from './text-search-paths'
import { ripgrepMatchRanges } from '../ripgrep/ripgrep-match-offsets'
import { decodeRipgrepLine } from '../ripgrep/ripgrep-line-decoding'
import { escapeGlobPath } from '../quick-open/quick-open-filter'
import { ripgrepPatternArgs } from '../ripgrep/ripgrep-pattern-mode-args'

export type SearchAccumulator = {
  fileMap: Map<string, SearchFileResult>
  totalMatches: number
  truncated: boolean
}

export function createAccumulator(): SearchAccumulator {
  return { fileMap: new Map(), totalMatches: 0, truncated: false }
}

export const DEFAULT_SEARCH_MAX_RESULTS = 2000
export const SEARCH_TIMEOUT_MS = 15_000
const SEARCH_JSON_STRUCTURE_LIMITS = {
  structuralTokens: 32 * 1024,
  nestingDepth: 16
} as const

// Why: keep search cheaper than opening a file; the editor read path has a larger cap (Monaco large-file handling).
const SEARCH_MAX_FILE_SIZE = 5 * 1024 * 1024

export type SearchOptionsLike = Pick<
  SearchOptions,
  | 'caseSensitive'
  | 'wholeWord'
  | 'useRegex'
  | 'includePattern'
  | 'excludePattern'
  | 'globsIgnoreCase'
  | 'maxResults'
> & {
  /** Root-relative, `/`-separated folders to skip. */
  excludePathPrefixes?: readonly string[]
  /** File name globs that, unlike an include glob, do not override .gitignore. */
  includeNameGlobs?: readonly string[]
}

// Windows fails to start a process whose command line exceeds 32,767 characters.
const MAX_EXCLUDE_FOLDER_GLOB_CHARS = 16_000

function excludeFolderGlobs(prefixes: readonly string[], otherArgs: readonly string[]): string[] {
  // Quoting can double an argument, so leave room for that.
  const otherChars = otherArgs.reduce((sum, arg) => sum + arg.length * 2 + 3, 0)
  const maxChars = Math.min(MAX_EXCLUDE_FOLDER_GLOB_CHARS, 32_000 - otherChars)
  let chars = 0
  return (
    prefixes
      // rg trims an unescaped trailing space.
      .map((prefix) => `!/${escapeGlobPath(prefix).replace(/ $/, '\\ ')}`)
      .filter((glob) => (chars += glob.length + '--glob "" '.length) <= maxChars)
  )
}

/** Search . or root-relative folders with cwd at the search root so anchored globs match root-relative paths. */
export function buildRgArgs(
  query: string,
  targets: readonly string[],
  opts: SearchOptionsLike
): string[] {
  const { modeArgs, pattern } = ripgrepPatternArgs(query, opts.useRegex, opts.wholeWord)
  const nameGlobs = opts.includeNameGlobs ?? []
  // rg never checks the folder it is told to search, or its parents, against excludes, so name what is under them too.
  const withDescendants = targets[0] !== '.'
  const globs = [
    ...toRgIncludeGlobs(opts.includePattern ?? '', withDescendants),
    ...toRgExcludeGlobs(opts.excludePattern ?? '', withDescendants)
  ].flatMap((glob) => ['--glob', glob])
  const filters = [
    ...nameGlobs.flatMap((glob) => ['--type-add', `orca:${glob}`]),
    ...(nameGlobs.length > 0 ? ['--type', 'orca'] : []),
    ...globs
  ]
  const args: string[] = [
    '--no-config',
    '--json',
    '--hidden',
    '--max-filesize',
    `${Math.floor(SEARCH_MAX_FILE_SIZE / 1024 / 1024)}M`,
    // rg buffers a whole file's matches before printing, so one dense file costs hundreds of MB without a cap.
    '--max-count',
    String(opts.maxResults ?? DEFAULT_SEARCH_MAX_RESULTS),
    ...(!opts.caseSensitive ? ['--ignore-case'] : []),
    ...(opts.globsIgnoreCase ? ['--glob-case-insensitive'] : []),
    ...(opts.wholeWord && opts.useRegex ? ['--word-regexp'] : []),
    ...modeArgs,
    ...filters,
    ...excludeFolderGlobs(opts.excludePathPrefixes ?? [], [...filters, pattern]).flatMap((glob) => [
      '--glob',
      glob
    ]),
    // Last so a broad include like `*` cannot re-include VCS metadata; later rg globs win.
    '--glob',
    '!{.git,.jj}',
    '--',
    pattern,
    ...targets
  ]
  return args
}

/** Return stop at maxResults and set truncated in the same tick before callers resolve/kill the process.
 * Local callers may translate absolute paths for WSL; relays need no transform. */
export function ingestRgJsonLine(
  line: string,
  rootPath: string,
  acc: SearchAccumulator,
  maxResults: number,
  transformAbsPath?: (p: string) => string | null
): 'continue' | 'stop' {
  if (acc.totalMatches >= maxResults) {
    return 'stop'
  }
  if (!line) {
    return 'continue'
  }
  let msg: RipgrepMatchMessage
  try {
    msg = parseRipgrepMatchJson(line, maxResults - acc.totalMatches, SEARCH_JSON_STRUCTURE_LIMITS)
  } catch {
    acc.truncated = true
    return 'continue'
  }
  if (msg.type !== 'match' || !msg.data) {
    return 'continue'
  }
  const data = msg.data
  const rawPath = data.path?.text
  if (typeof rawPath !== 'string') {
    // File APIs accept strings, so byte-only filenames cannot be opened losslessly.
    acc.truncated = true
    return 'continue'
  }
  const mappedPath = transformAbsPath ? transformAbsPath(rawPath) : rawPath
  if (mappedPath === null) {
    acc.truncated = true
    return 'continue'
  }
  const absPath = resolveSearchResultPath(rootPath, mappedPath)
  const relPath = normalizeRelativePath(relativeToSearchRoot(rootPath, absPath), rootPath)
  const { text: lineContent, readOffset } = decodeRipgrepLine(data.lines)
  // rg sends no submatch for a failed lookbehind, but also for real matches on blank or unterminated lines.
  if (data.submatches?.length === 0 && /[^\r\n]\r?\n$/.test(data.lines?.text?.slice(-3) ?? '')) {
    return 'continue'
  }
  const locate = createMatchLineLocator(lineContent, data.line_number ?? 0)
  for (const sub of ripgrepMatchRanges(lineContent, data.submatches ?? [], readOffset, () => {
    acc.truncated = true
  })) {
    let fileResult = acc.fileMap.get(absPath)
    if (!fileResult) {
      fileResult = { filePath: absPath, relativePath: relPath, matches: [], matchCount: 0 }
      acc.fileMap.set(absPath, fileResult)
    }
    if (
      pushSearchMatch({
        fileResult,
        accumulator: acc,
        ...locate(sub.start, sub.end),
        maxResults
      }) === 'stop'
    ) {
      return 'stop'
    }
  }
  return 'continue'
}

/** Locate all columns in git-grep’s line-level hits; incompatible ERE queries return null for whole-line highlighting. */
export function buildSubmatchRegex(
  query: string,
  opts: { useRegex?: boolean; wholeWord?: boolean; caseSensitive?: boolean }
): RegExp | null {
  let pattern = opts.useRegex ? query : escapeRegex(query)
  if (opts.wholeWord) {
    pattern = `\\b${pattern}\\b`
  }
  try {
    return new RegExp(pattern, `g${opts.caseSensitive ? '' : 'i'}`)
  } catch {
    return null
  }
}

export function ingestGitGrepLine(
  line: string,
  rootPath: string,
  submatchRegex: RegExp | null,
  acc: SearchAccumulator,
  maxResults: number
): 'continue' | 'stop' {
  if (acc.totalMatches >= maxResults) {
    return 'stop'
  }
  if (!line) {
    return 'continue'
  }

  // Parse modern filename-NUL-line-NUL-content and retain colon output compatibility for older Git hosts.
  const nullIdx = line.indexOf('\0')
  if (nullIdx === -1) {
    return 'continue'
  }
  const relPath = normalizeRelativePath(line.slice(0, nullIdx), rootPath)
  const rest = line.slice(nullIdx + 1)
  const secondNullIdx = rest.indexOf('\0')
  let lineNumberText: string
  let lineContent: string
  if (secondNullIdx !== -1) {
    lineNumberText = rest.slice(0, secondNullIdx)
    lineContent = rest.slice(secondNullIdx + 1).replace(/\n$/, '')
  } else {
    const colonIdx = rest.indexOf(':')
    if (colonIdx === -1) {
      return 'continue'
    }
    lineNumberText = rest.slice(0, colonIdx)
    lineContent = rest.slice(colonIdx + 1).replace(/\n$/, '')
  }
  if (!/^\d+$/.test(lineNumberText)) {
    return 'continue'
  }
  const lineNum = Number(lineNumberText)

  const absPath = joinSearchRoot(rootPath, relPath)
  const getFileResult = (): SearchFileResult => {
    let fileResult = acc.fileMap.get(absPath)
    if (!fileResult) {
      fileResult = { filePath: absPath, relativePath: relPath, matches: [], matchCount: 0 }
      acc.fileMap.set(absPath, fileResult)
    }
    return fileResult
  }

  // Git-valid patterns can be invalid JS regexes; keep their hits with whole-line highlighting.
  if (submatchRegex === null) {
    const fileResult = getFileResult()
    return pushSearchMatch({
      fileResult,
      accumulator: acc,
      lineContent,
      matchStart: 0,
      matchLength: lineContent.length,
      lineNumber: lineNum,
      maxResults
    })
  }

  submatchRegex.lastIndex = 0
  let m: RegExpExecArray | null
  let acceptedLineMatch = false
  while ((m = submatchRegex.exec(lineContent)) !== null) {
    const fileResult = getFileResult()
    acceptedLineMatch = true
    if (
      pushSearchMatch({
        fileResult,
        accumulator: acc,
        lineContent,
        matchStart: m.index,
        matchLength: m[0].length,
        lineNumber: lineNum,
        maxResults
      }) === 'stop'
    ) {
      return 'stop'
    }
    // Prevent infinite loop on zero-length regex matches.
    if (m[0].length === 0) {
      submatchRegex.lastIndex++
    }
  }
  // JS regex disagreement must not discard a Git-confirmed, navigable hit.
  if (!acceptedLineMatch) {
    const fileResult = getFileResult()
    if (
      pushSearchMatch({
        fileResult,
        accumulator: acc,
        lineContent,
        matchStart: 0,
        matchLength: lineContent.length,
        lineNumber: lineNum,
        maxResults
      }) === 'stop'
    ) {
      return 'stop'
    }
  }
  return 'continue'
}

export function finalize(acc: SearchAccumulator): SearchResult {
  return normalizeSearchResult({
    files: sortedSearchFiles(acc.fileMap),
    totalMatches: acc.totalMatches,
    truncated: acc.truncated
  })
}
