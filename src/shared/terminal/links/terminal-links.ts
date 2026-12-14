import {
  normalizeAbsolutePath,
  type NormalizeAbsolutePathOptions
} from '../../file-links/file-link-path-normalization'
import { sliceCandidatePastRootSegments } from '../../file-access/cross-platform-path'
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
import { createTerminalLineSuffixReader } from './terminal-file-link-line-suffix'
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
// Why an ASCII boundary: `psql:/a.sql:12` ends a word in `l:`, not drive L; CJK prose (`见C:\a.ts`) still starts a drive.
const ASCII_WORD_CHAR = '[A-Za-z0-9_]'
const LOCAL_PATH_ROOTS = String.raw`~[\\/]|[\\/]|\.{1,2}[\\/]|(?<!${ASCII_WORD_CHAR})[A-Za-z]:[\\/]|${RELATIVE_WORD_ROOT}`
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

const WORD_GLUED_DRIVE_PATTERN = new RegExp(String.raw`^${ASCII_WORD_CHAR}[A-Za-z]:[\\/]$`)

// Why: a flag can glue onto a drive (`-IC:\include\a.h`), so the `X:` the root boundary skipped stays a reading the host settles.
// An earlier match's `X:` (`/usr/bin:/bin`) is a list separator, not a skipped drive.
function readWordGluedDriveRange(
  lineText: string,
  range: DetectedTerminalFileLinkRange,
  previousMatchEndIndex: number
): DetectedTerminalFileLinkRange | null {
  const driveStart = range.startIndex - 2
  if (
    driveStart < Math.max(1, previousMatchEndIndex) ||
    !WORD_GLUED_DRIVE_PATTERN.test(lineText.slice(driveStart - 1, range.startIndex + 1))
  ) {
    return null
  }
  return {
    text: lineText.slice(driveStart, range.startIndex) + range.text,
    startIndex: driveStart,
    endIndex: range.endIndex
  }
}

// Why: git diff headers prefix repo-root paths (`a/`, mnemonic `i/`, `1/`); like VS Code, offer them without.
const GIT_DIFF_PATH_PREFIX_PATTERN = /^[abciow12]\//
// Why: git's rename/copy headers (`-M`/`-C`) name repo-root paths with no a/ or b/ prefix.
const GIT_RENAME_COPY_HEADER_PATTERN = /^(?:rename|copy) (?:from|to) /
// Why: a `Binary files a/old and b/new differ` line names both repo-root paths with the a/ b/ prefix.
const GIT_BINARY_FILES_PREFIX = 'Binary files '
const GIT_BINARY_FILES_PATH_JOINER = ' and '
const isGitBinaryFilesPath = (lineText: string, startIndex: number): boolean =>
  lineText.startsWith(GIT_BINARY_FILES_PREFIX) &&
  (startIndex === GIT_BINARY_FILES_PREFIX.length ||
    (startIndex >= GIT_BINARY_FILES_PATH_JOINER.length &&
      lineText.startsWith(
        GIT_BINARY_FILES_PATH_JOINER,
        startIndex - GIT_BINARY_FILES_PATH_JOINER.length
      )))

function readGitDiffUnprefixedRange(
  lineText: string,
  range: DetectedTerminalFileLinkRange
): DetectedTerminalFileLinkRange | null {
  const renameOrCopy = GIT_RENAME_COPY_HEADER_PATTERN.exec(lineText)
  if (renameOrCopy) {
    return range.startIndex === renameOrCopy[0].length ? range : null
  }
  const header = /^[-+]{3} /.test(lineText)
    ? range.startIndex === 4
    : lineText.startsWith('diff --git ') || isGitBinaryFilesPath(lineText, range.startIndex)
  return header && GIT_DIFF_PATH_PREFIX_PATTERN.test(range.text)
    ? { text: range.text.slice(2), startIndex: range.startIndex + 2, endIndex: range.endIndex }
    : null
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
  repoRootPaths: ParsedTerminalFileLink[]
} {
  const paths: ParsedTerminalFileLink[] = []
  const spacedPaths: ParsedTerminalFileLink[] = []
  const repoRootPaths: ParsedTerminalFileLink[] = []
  if (!hasPathSeparator(lineText)) {
    return { paths, spacedPaths, repoRootPaths }
  }
  let grownWordEndIndex = 0
  let matchEndIndex = 0
  const pathRegex = windowsHost ? WINDOWS_HOST_LOCAL_PATH_REGEX : LOCAL_PATH_REGEX
  for (const match of lineText.matchAll(pathRegex)) {
    const rawStart = match.index ?? 0
    const previousMatchEndIndex = matchEndIndex
    matchEndIndex = rawStart + match[0].length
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
    const wordGluedDrive = readWordGluedDriveRange(lineText, range, previousMatchEndIndex)
    for (const reading of [unglued, proseCut, scoped, wordGluedDrive]) {
      const readingLink = reading ? toParsedTerminalFileLink(reading) : null
      if (readingLink) {
        spacedPaths.push(readingLink)
      }
    }
    const gitDiffUnprefixed = readGitDiffUnprefixedRange(lineText, range)
    const gitDiffLink = gitDiffUnprefixed ? toParsedTerminalFileLink(gitDiffUnprefixed) : null
    if (gitDiffLink) {
      repoRootPaths.push(gitDiffLink)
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
    const grown = growSpacedPathRanges(lineText, range, matchEndIndex)
    grownWordEndIndex = grown.wordEndIndex
    // Why: `"-IC:\Program Files\a.h"` grows from the glued drive too; the host keeps the reading that exists.
    const gluedDriveGrowth = wordGluedDrive
      ? growSpacedPathRanges(lineText, wordGluedDrive, matchEndIndex).ranges
      : []
    for (const spacedRange of [...grown.ranges, ...gluedDriveGrowth]) {
      const spacedLink = toParsedTerminalFileLink(spacedRange)
      if (spacedLink) {
        spacedPaths.push(spacedLink)
      }
    }
  }
  return { paths, spacedPaths, repoRootPaths }
}

export type TerminalFileLinkReadings = {
  /** Paths as written: markdown destinations, file URIs, unspaced paths, bare filenames. */
  links: ParsedTerminalFileLink[]
  /** A path continued across the following words or cut before glued prose; act on one only after the host finds it exists. */
  guesses: ParsedTerminalFileLink[]
  /** Guesses git printed relative to the repository root (diff headers), not the cwd. */
  repoRootGuesses: ParsedTerminalFileLink[]
}

export function extractTerminalFileLinkReadings(
  lineText: string,
  windowsHost = false
): TerminalFileLinkReadings {
  const markdown = detectTerminalMarkdownFileLinks(lineText)
  const uriLinks = detectTerminalFileUriLinks(markdown.remainingText)
  const { paths, spacedPaths, repoRootPaths } = detectLocalPathLinks(
    markdown.remainingText,
    windowsHost
  )
  const claimingLinks = [...markdown.links, ...uriLinks, ...paths]
  const claimed = mergeTerminalFileLinkRanges(
    claimingLinks.map(({ startIndex, endIndex }): [number, number] => [startIndex, endIndex])
  )
  const bare = detectBareFilenameLinks(markdown.remainingText, claimed)
  const withLine = createTerminalLineSuffixReader(markdown.remainingText)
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
    ].map(withLine),
    repoRootGuesses: repoRootPaths.map(withLine)
  }
}

export function extractTerminalFileLinks(
  lineText: string,
  windowsHost = false
): ParsedTerminalFileLink[] {
  return extractTerminalFileLinkReadings(lineText, windowsHost).links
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

export function isPathInsideWorktree(
  filePath: string,
  worktreePath: string,
  options?: NormalizeAbsolutePathOptions
): boolean {
  const normalizedFile = normalizeAbsolutePath(filePath, options)
  const normalizedWorktree = normalizeAbsolutePath(worktreePath, options)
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

export function toWorktreeRelativePath(
  filePath: string,
  worktreePath: string,
  options?: NormalizeAbsolutePathOptions
): string | null {
  const normalizedFile = normalizeAbsolutePath(filePath, options)
  const normalizedWorktree = normalizeAbsolutePath(worktreePath, options)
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
  return sliceCandidatePastRootSegments(normalizedWorktree.comparisonKey, normalizedFile.normalized)
}
