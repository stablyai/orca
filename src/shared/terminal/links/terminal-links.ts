import { normalizeAbsolutePath } from '../../file-links/file-link-path-normalization'
import { resolveExplicitFileLinkTarget } from '../../file-links/explicit-file-link-target'
import { detectBareFilenameLinks } from './terminal-bare-file-link-detection'
import {
  hasPathSeparator,
  mergeTerminalFileLinkRanges,
  readParenthesizedTerminalPathRange,
  toParsedTerminalFileLink,
  trimGluedNonAsciiProse,
  trimLeadingGluedCjkProse,
  trimTerminalPathBoundaryPunctuation,
  type DetectedTerminalFileLinkRange
} from './terminal-file-link-detection-ranges'
import {
  detectQuotedSpacedPathRanges,
  growSpacedPathRanges
} from './terminal-spaced-path-candidates'
import { detectTerminalFileUriLinks } from './terminal-file-uri-link'
import { TERMINAL_LINE_HASH_FRAGMENT } from './terminal-file-url-target'
import { detectTerminalMarkdownFileLinks } from './terminal-markdown-file-links'

export type ParsedTerminalFileLink = {
  pathText: string
  line: number | null
  column: number | null
  startIndex: number
  endIndex: number
  displayText: string
}

export type ResolvedTerminalFileLink = Pick<ParsedTerminalFileLink, 'line' | 'column'> & {
  absolutePath: string
}

// Ported from VSCode's terminal link detectors (MIT): local paths from
// `terminalLocalLinkDetector.ts`, bare words from `terminalWordLinkDetector.ts`.
// Two passes match VSCode's split: separator paths, plus conservative bare
// filename tokens that only become links if they resolve against the cwd.

// Match separator paths with optional :line:col or #L10 fragment; preserve route punctuation (app/(shop)/[id]), Japanese middle dots and tildes without swallowing prose.
const RELATIVE_WORD_ROOT = String.raw`[\p{L}\p{N}\p{M}._-]+[\\/]`
const LOCAL_PATH_ROOTS = String.raw`~[\\/]|[\\/]|\.{1,2}[\\/]|[A-Za-z]:[\\/]|${RELATIVE_WORD_ROOT}`
const LOCAL_PATH_CHAR = String.raw`[\p{L}\p{N}\p{M}._~\-/%+@\\()[\]\u30FB\uFF65\u301C\uFF5E]`
const LOCAL_PATH_BODY = String.raw`${LOCAL_PATH_CHAR}*(?::\d+)?(?::\d+)?(?:${TERMINAL_LINE_HASH_FRAGMENT})?`
// Why: only a Windows host reads URL-style `/E:/…` (rendered Markdown) as one drive path; POSIX keeps `/a:/b` as a `:` list.
const WINDOWS_ROOTED_DRIVE_ROOT = String.raw`\/[A-Za-z]:\/`
// Why: a UNC host or share may end in `$` (`\\wsl$`, `\\server\C$`); elsewhere `$` stays shell text (`$HOME`, `$Recycle.Bin`).
const UNC_ROOT_SEGMENT = String.raw`[\p{L}\p{N}\p{M}._-]+(?:\$(?=[\\/]|(?!${LOCAL_PATH_CHAR})))?`
const WINDOWS_UNC_ROOT = String.raw`[\\/]{2}${UNC_ROOT_SEGMENT}[\\/]${UNC_ROOT_SEGMENT}`

const LOCAL_PATH_REGEX = new RegExp(`(?:${LOCAL_PATH_ROOTS})${LOCAL_PATH_BODY}`, 'gu')
const WINDOWS_HOST_LOCAL_PATH_REGEX = new RegExp(
  `(?:${WINDOWS_UNC_ROOT}|${WINDOWS_ROOTED_DRIVE_ROOT}|${LOCAL_PATH_ROOTS})${LOCAL_PATH_BODY}`,
  'gu'
)

const SCOPE_MARK_BOUNDARY_PATTERN = /[\s\p{Ps}\p{Pi}"'`]/u
// Why: a scope is a word name; rooted ranges after `@` (`@/lib/u` aliases, `@./x`, `@C:\x`) are never scoped packages.
const SCOPE_NAME_ROOT_REGEX = new RegExp(String.raw`^(?!\.)${RELATIVE_WORD_ROOT}`, 'u')

function readScopedPackageRange(
  lineText: string,
  range: DetectedTerminalFileLinkRange
): DetectedTerminalFileLinkRange | null {
  const markIndex = range.startIndex - 1
  if (lineText[markIndex] !== '@') {
    return null
  }
  const before = lineText[markIndex - 1]
  if (
    (before !== undefined && !SCOPE_MARK_BOUNDARY_PATTERN.test(before)) ||
    !SCOPE_NAME_ROOT_REGEX.test(range.text)
  ) {
    return null
  }
  return { text: `@${range.text}`, startIndex: markIndex, endIndex: range.endIndex }
}

const URI_PREFIX_CHAR_PATTERN = /^[A-Za-z0-9+./:-]$/

function getImmediateUriPrefix(lineText: string, endIndex: number): string {
  let start = endIndex
  while (start > 0 && URI_PREFIX_CHAR_PATTERN.test(lineText[start - 1])) {
    start -= 1
  }
  return lineText.slice(start, endIndex)
}

function isInsideUriScheme(lineText: string, range: DetectedTerminalFileLinkRange): boolean {
  const prefix = getImmediateUriPrefix(lineText, range.startIndex)
  // Why: local-path matching can start at the `//host/path` portion of a URL.
  return (
    range.text.includes('://') ||
    (/[A-Za-z][A-Za-z0-9+.-]*:(?:\/\/)?$/.test(prefix) &&
      (prefix.endsWith('://') || range.text.startsWith('//')))
  )
}

/** Separator paths plus their spaced extensions, ported from VS Code TerminalLocalLinkDetector. */
function detectLocalPathLinks(
  lineText: string,
  windowsHost: boolean
): {
  paths: ParsedTerminalFileLink[]
  spacedPaths: ParsedTerminalFileLink[]
} {
  const paths: ParsedTerminalFileLink[] = []
  const spacedPaths: ParsedTerminalFileLink[] = []
  if (!hasPathSeparator(lineText)) {
    return { paths, spacedPaths }
  }
  let grownWordEndIndex = 0
  const pathRegex = windowsHost ? WINDOWS_HOST_LOCAL_PATH_REGEX : LOCAL_PATH_REGEX
  for (const match of lineText.matchAll(pathRegex)) {
    const rawStart = match.index ?? 0
    const literalRange = trimTerminalPathBoundaryPunctuation(match[0], rawStart)
    const parenthesizedRange = readParenthesizedTerminalPathRange(match[0], rawStart)
    const range = parenthesizedRange ?? literalRange
    if (!range || !hasPathSeparator(range.text) || isInsideUriScheme(lineText, range)) {
      continue
    }
    const link = toParsedTerminalFileLink(range)
    if (link) {
      paths.push(link)
    }
    // A guess: `docs/v2메모` may be the real name, so the host settles which reading exists.
    const unglued = trimGluedNonAsciiProse(range)
    // Prose glued on the left (`见src/a.ts文件`) is cut after the right side; `作业1/` keeps the right-cut reading.
    const proseCut = trimLeadingGluedCjkProse(unglued ?? range)
    // Why: a word-start `@` begins a scoped package (`@scope/pkg/a.ts`) or an agent mention (`@src/a.ts`); the host keeps the `@` reading only if it exists.
    const scoped = readScopedPackageRange(lineText, range)
    for (const reading of [unglued, proseCut, scoped]) {
      const readingLink = reading ? toParsedTerminalFileLink(reading) : null
      if (readingLink) {
        spacedPaths.push(readingLink)
      }
    }
    // A closer followed by prose may also be a literal filename; let the host settle that reading.
    if (parenthesizedRange && literalRange && literalRange.endIndex > range.endIndex) {
      const literalLink = toParsedTerminalFileLink(literalRange)
      if (literalLink) {
        spacedPaths.push(literalLink)
      }
    }
    // Why: a path inside an earlier path's word (`a!b/c`) shares its growth; regrowing would rescan the word.
    if (rawStart < grownWordEndIndex) {
      continue
    }
    const grown = growSpacedPathRanges(lineText, range, rawStart + match[0].length)
    grownWordEndIndex = grown.wordEndIndex
    for (const spacedRange of grown.ranges) {
      const spacedLink = toParsedTerminalFileLink(spacedRange)
      if (spacedLink) {
        spacedPaths.push(spacedLink)
      }
    }
  }
  return { paths, spacedPaths }
}

export type TerminalFileLinkReadings = {
  /** Paths as written: markdown destinations, file URIs, unspaced paths, bare filenames. */
  links: ParsedTerminalFileLink[]
  /** A path continued across the following words or cut before glued prose; act on one only after the host finds it exists. */
  guesses: ParsedTerminalFileLink[]
}

export function extractTerminalFileLinkReadings(
  lineText: string,
  windowsHost = false
): TerminalFileLinkReadings {
  const markdown = detectTerminalMarkdownFileLinks(lineText)
  const uriLinks = detectTerminalFileUriLinks(markdown.remainingText)
  const { paths, spacedPaths } = detectLocalPathLinks(markdown.remainingText, windowsHost)
  const claimingLinks = [...markdown.links, ...uriLinks, ...paths]
  const claimed = mergeTerminalFileLinkRanges(
    claimingLinks.map(({ startIndex, endIndex }): [number, number] => [startIndex, endIndex])
  )
  const bare = detectBareFilenameLinks(markdown.remainingText, claimed)
  const withLine = (link: ParsedTerminalFileLink): ParsedTerminalFileLink =>
    withToolLineSuffix(withQuotedLineSuffix(link, markdown.remainingText), markdown.remainingText)
  // Growth already reads a quoted path whose first word has a separator.
  const grownRanges = new Set(spacedPaths.map((link) => `${link.startIndex}:${link.endIndex}`))
  return {
    links: [...claimingLinks, ...bare.links].map(withLine).sort(byStart),
    guesses: [
      ...spacedPaths,
      ...bare.guesses,
      ...detectQuotedSpacedPathRanges(markdown.remainingText).flatMap((range) =>
        grownRanges.has(`${range.startIndex}:${range.endIndex}`)
          ? []
          : (toParsedTerminalFileLink(range) ?? [])
      )
    ].map(withLine)
  }
}

export function extractTerminalFileLinks(
  lineText: string,
  windowsHost = false
): ParsedTerminalFileLink[] {
  return extractTerminalFileLinkReadings(lineText, windowsHost).links
}

// Python tracebacks print `File "path", line 42` (as VS Code reads, microsoft/vscode#40468); Gradle prints
// `Build file 'path' line: 6`; other tools print `"path":12:4`.
// Why the lookahead: in compact JSON (`{"src/a.ts":95,"b"`, `:87.5`, `:12e3}`) the number is a value, not a line.
const QUOTED_LINE_SUFFIX_REGEX =
  /["'](?:(?:, line | line: )(\d+)|:(\d+)(?::(\d+))?(?=[:,]?(?:[\s;)\]}]|$)))/y
const JSON_KEY_OPEN_PREFIX_REGEX = /[{,]\s*$/
const JSON_VALUE_AFTER_NUMBER_REGEX = /^\s*[,}]/

function withQuotedLineSuffix(
  link: ParsedTerminalFileLink,
  lineText: string
): ParsedTerminalFileLink {
  if (link.line !== null) {
    return link
  }
  QUOTED_LINE_SUFFIX_REGEX.lastIndex = link.endIndex
  const match = QUOTED_LINE_SUFFIX_REGEX.exec(lineText)
  if (!match) {
    return link
  }
  const line = Number(match[1] ?? match[2]) || null
  if (line === null) {
    return link
  }
  const column = Number(match[3]) || null
  // Why: spaced JSON (`{"src/a.ts":95, "dist/b.js":4}`) has a single `:number` after `{` or `,`, not a file line.
  if (
    match[2] !== undefined &&
    column === null &&
    JSON_KEY_OPEN_PREFIX_REGEX.test(lineText.slice(0, Math.max(0, link.startIndex - 1))) &&
    JSON_VALUE_AFTER_NUMBER_REGEX.test(lineText.slice(QUOTED_LINE_SUFFIX_REGEX.lastIndex))
  ) {
    return link
  }
  return { ...link, line, column }
}

// .NET prints `Program.cs:line 12`, bash `a.sh: line 12`, Perl `a.pl line 12`, PHP `a.php on line 12`;
// Maven's javac prints `Foo.java:[12,5]` (as VS Code reads).
const TOOL_LINE_SUFFIX_REGEX = /(?:: ?| on | )line (\d+)(?!\w)|:\[(\d+)(?:,(\d+))?\]/y
const LINE_WORD = ':line'

function withToolLineSuffix(
  link: ParsedTerminalFileLink,
  lineText: string
): ParsedTerminalFileLink {
  if (link.line !== null) {
    return link
  }
  // Why: growing a spaced path (`C:\My App\a.cs:line 12`) takes `:line` into its last word.
  const swallowed = link.pathText.endsWith(LINE_WORD) ? LINE_WORD.length : 0
  TOOL_LINE_SUFFIX_REGEX.lastIndex = link.endIndex - swallowed
  const match = TOOL_LINE_SUFFIX_REGEX.exec(lineText)
  if (!match) {
    return link
  }
  const line = Number(match[1] ?? match[2]) || null
  if (line === null) {
    return link
  }
  return {
    ...link,
    pathText: link.pathText.slice(0, link.pathText.length - swallowed),
    endIndex: link.endIndex - swallowed,
    displayText: link.displayText.slice(0, link.displayText.length - swallowed),
    line,
    column: Number(match[3]) || null
  }
}

function byStart(a: ParsedTerminalFileLink, b: ParsedTerminalFileLink): number {
  return a.startIndex - b.startIndex || b.endIndex - a.endIndex
}

export function resolveTerminalFileLink(
  parsed: ParsedTerminalFileLink,
  cwd: string,
  homePath?: string | null
): ResolvedTerminalFileLink | null {
  return resolveExplicitFileLinkTarget(parsed, cwd, homePath)
}

// Why: a drive root normalizes to `d:/` and the POSIX root to `/`, which already end in the separator.
function descendantPrefix(normalizedPath: string): string {
  return normalizedPath.endsWith('/') ? normalizedPath : `${normalizedPath}/`
}

export function isPathInsideWorktree(filePath: string, worktreePath: string): boolean {
  const normalizedFile = normalizeAbsolutePath(filePath)
  const normalizedWorktree = normalizeAbsolutePath(worktreePath)
  if (
    !normalizedFile ||
    !normalizedWorktree ||
    normalizedFile.rootKind !== normalizedWorktree.rootKind
  ) {
    return false
  }
  if (normalizedFile.comparisonKey === normalizedWorktree.comparisonKey) {
    return true
  }
  return normalizedFile.comparisonKey.startsWith(descendantPrefix(normalizedWorktree.comparisonKey))
}

export function toWorktreeRelativePath(filePath: string, worktreePath: string): string | null {
  const normalizedFile = normalizeAbsolutePath(filePath)
  const normalizedWorktree = normalizeAbsolutePath(worktreePath)
  if (
    !normalizedFile ||
    !normalizedWorktree ||
    normalizedFile.rootKind !== normalizedWorktree.rootKind
  ) {
    return null
  }
  if (normalizedFile.comparisonKey === normalizedWorktree.comparisonKey) {
    return ''
  }
  if (
    !normalizedFile.comparisonKey.startsWith(descendantPrefix(normalizedWorktree.comparisonKey))
  ) {
    return null
  }
  return normalizedFile.normalized.slice(descendantPrefix(normalizedWorktree.normalized).length)
}
