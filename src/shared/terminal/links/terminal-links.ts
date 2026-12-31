import {
  normalizeAbsolutePath,
  type NormalizeAbsolutePathOptions
} from '../../file-links/file-link-path-normalization'
import { sliceCandidatePastRootSegments } from '../../file-access/cross-platform-path'
import { resolveExplicitFileLinkTarget } from '../../file-links/explicit-file-link-target'
import { detectBareFilenameLinks } from './terminal-bare-file-link-detection'
import { readDollarNameRanges } from './terminal-dollar-name-path'
import {
  LOCAL_PATH_ROOTS,
  SKIP_NON_PATH_WORD,
  readGoEscapeSplitRanges,
  readScopedPackageRange,
  readWordGluedDriveRange
} from './terminal-local-path-readings'
import {
  hasPathSeparator,
  LOCAL_PATH_CHAR,
  LOCAL_PATH_FOLDER_MARK,
  LOCAL_PATH_LOCATION,
  mergeTerminalFileLinkRanges,
  readParenthesizedTerminalPathRange,
  terminalFileLinkRangesOverlap,
  toParsedTerminalFileLink,
  trimGluedNonAsciiProse,
  trimLeadingGluedCjkProse,
  trimTerminalPathBoundaryPunctuation,
  type DetectedTerminalFileLinkRange
} from './terminal-file-link-detection-ranges'
import {
  detectQuotedSpacedPathRanges,
  growSpacedPathStartRanges,
  quotedPathLinks,
  type SpacedPathGrowthStart
} from './terminal-spaced-path-candidates'
import { growFullWidthPathRanges } from './terminal-full-width-path-candidates'
import { detectTerminalFileUriLinks } from './terminal-file-uri-link'
import { createTerminalLineSuffixReader } from './terminal-file-link-line-suffix'
import { detectTerminalMarkdownFileLinks } from './terminal-markdown-file-links'
import { readGrepContextLineLinks } from './terminal-grep-context-line-link'
import {
  detectGitBraceRenameLinks,
  detectGitSinglePathLinks
} from './terminal-git-brace-rename-links'
import { findRemoteTargetRanges } from './terminal-remote-target'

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
// Why: Go's module cache spells a capital as `!` + lowercase (`github.com/!burnt!sushi/toml`); a drive (`cjs.js!c:\a.css`) is never escaped.
// Also keep ISO-8601 timestamp tails (including fractional seconds and offsets like `:30:00.123-05:00`) intact before any `:line:col` suffix.
const LOCAL_PATH_TIMESTAMP_TAIL = String.raw`(?<=\d{4}-\d\d-\d\d[Tt_]\d\d):\d\d(?::\d\d(?:\.\d+)?)?(?:[Zz]|[+-]\d\d:?\d\d)`
const LOCAL_PATH_BODY = String.raw`${LOCAL_PATH_CHAR}*(?:(?:!(?![a-z]:[\\/])[a-z]|${LOCAL_PATH_FOLDER_MARK}|${LOCAL_PATH_TIMESTAMP_TAIL})${LOCAL_PATH_CHAR}*)*${LOCAL_PATH_LOCATION}`
// Why: only a Windows host reads URL-style `/E:/…` (rendered Markdown) as one drive path; POSIX keeps `/a:/b` as a `:` list.
const WINDOWS_ROOTED_DRIVE_ROOT = String.raw`\/[A-Za-z]:\/`
// Why: a UNC host or share may end in `$` (`\\wsl$`, `\\server\C$`); elsewhere `$` stays shell text (`$HOME`, `$Recycle.Bin`).
const UNC_ROOT_SEGMENT = String.raw`[\p{L}\p{N}\p{M}._-]+(?:\$(?=[\\/]|(?!${LOCAL_PATH_CHAR})))?`
const WINDOWS_UNC_ROOT = String.raw`[\\/]{2}${UNC_ROOT_SEGMENT}[\\/]${UNC_ROOT_SEGMENT}`
// Why: Rust tools (Codex, cargo) print canonicalized Win32 verbatim paths (`\\?\C:\a.rs`, `\\?\UNC\srv\share`).
const WINDOWS_VERBATIM_ROOT = String.raw`\\\\\?\\(?:UNC\\${UNC_ROOT_SEGMENT}\\${UNC_ROOT_SEGMENT}|[A-Za-z]:\\)`

function localPathRegex(roots: string): RegExp {
  return new RegExp(`((?:${roots})${LOCAL_PATH_BODY})|${SKIP_NON_PATH_WORD}`, 'gu')
}

const LOCAL_PATH_REGEX = localPathRegex(LOCAL_PATH_ROOTS)
const WINDOWS_HOST_LOCAL_PATH_REGEX = localPathRegex(
  `${WINDOWS_VERBATIM_ROOT}|${WINDOWS_UNC_ROOT}|${WINDOWS_ROOTED_DRIVE_ROOT}|${LOCAL_PATH_ROOTS}`
)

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

function isInsideUriScheme(lineText: string, range: DetectedTerminalFileLinkRange): boolean {
  if (range.text.includes('://')) {
    return true
  }
  // Why: local-path matching can start at the `//host/path` portion of a URL.
  const followsSchemeSlashes = lineText.endsWith('://', range.startIndex)
  if (!followsSchemeSlashes && !range.text.startsWith('//')) {
    return false
  }
  const colonIndex = range.startIndex - (followsSchemeSlashes ? 3 : 1)
  if (lineText[colonIndex] !== ':') {
    return false
  }
  // Why: read back only to the scheme's nearest letter; scanning the whole `a:b:c` list is quadratic.
  let index = colonIndex - 1
  while (index >= 0 && /[0-9+.-]/.test(lineText[index])) {
    index -= 1
  }
  return index >= 0 && /[A-Za-z]/.test(lineText[index])
}

/** Separator paths plus their spaced extensions, ported from VS Code TerminalLocalLinkDetector. */
function detectLocalPathLinks(
  lineText: string,
  windowsHost: boolean,
  remote: readonly [number, number][]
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
  const hasDollar = lineText.includes('$')
  let grownWordEndIndex = 0
  let matchEndIndex = 0
  let dollarPathEndIndex = 0
  const pathRegex = windowsHost ? WINDOWS_HOST_LOCAL_PATH_REGEX : LOCAL_PATH_REGEX
  for (const match of lineText.matchAll(pathRegex)) {
    const matchedPath = match[1]
    if (!matchedPath) {
      continue
    }
    const rawStart = match.index ?? 0
    const previousMatchEndIndex = matchEndIndex
    matchEndIndex = rawStart + matchedPath.length
    const pathStart = { text: '', startIndex: rawStart, endIndex: rawStart + 1 }
    if (terminalFileLinkRangesOverlap(pathStart, remote)) {
      continue
    }
    const literalRange = trimTerminalPathBoundaryPunctuation(matchedPath, rawStart)
    const parenthesizedRange = readParenthesizedTerminalPathRange(matchedPath, rawStart)
    const range = parenthesizedRange ?? literalRange
    if (!range || !hasPathSeparator(range.text) || isInsideUriScheme(lineText, range)) {
      continue
    }
    const link = toParsedTerminalFileLink(range)
    if (link) {
      paths.push(link)
    }
    // Why: grep prints the path first on a context line, so only a line-start word is read as one.
    if (rawStart === 0) {
      spacedPaths.push(...readGrepContextLineLinks(matchedPath))
    }
    // Why: a path inside an earlier `$` path shares its end; rereading would rescan the rest of the word.
    const dollarPaths =
      hasDollar && rawStart >= dollarPathEndIndex
        ? readDollarNameRanges(lineText, rawStart, matchEndIndex, matchedPath)
        : []
    const growthStarts: SpacedPathGrowthStart[] = []
    for (const start of [{ range, rawEndIndex: matchEndIndex }, ...dollarPaths]) {
      const path = start.range
      // A guess: `docs/v2메모` may be the real name, so the host settles which reading exists.
      const unglued = trimGluedNonAsciiProse(path)
      // Prose glued on the left (`见src/a.ts文件`) is cut after the right side; `作业1/` keeps the right-cut reading.
      const proseCut = trimLeadingGluedCjkProse(unglued ?? path)
      // Why: a word-start `@` begins a scoped package (`@scope/pkg/a.ts`) or an agent mention (`@src/a.ts`); the host keeps the `@` reading only if it exists.
      const scoped = readScopedPackageRange(lineText, path)
      const wordGluedDrive = readWordGluedDriveRange(lineText, path, previousMatchEndIndex)
      // Why: `"-IC:\Program Files\a.h"` grows from the glued drive too; the host keeps the reading that exists.
      growthStarts.push(start, ...(wordGluedDrive ? [{ ...start, range: wordGluedDrive }] : []))
      const dollarReading = path === range ? null : path
      for (const reading of [
        dollarReading,
        unglued,
        proseCut,
        scoped,
        wordGluedDrive,
        ...readGoEscapeSplitRanges(path),
        ...growFullWidthPathRanges(lineText, path, start.rawEndIndex).ranges.filter(
          (grown) => !terminalFileLinkRangesOverlap(grown, remote)
        )
      ]) {
        const readingLink = reading ? toParsedTerminalFileLink(reading) : null
        if (readingLink) {
          spacedPaths.push(readingLink)
        }
      }
      const gitDiffUnprefixed = readGitDiffUnprefixedRange(lineText, path)
      const gitDiffLink = gitDiffUnprefixed ? toParsedTerminalFileLink(gitDiffUnprefixed) : null
      if (gitDiffLink) {
        repoRootPaths.push(gitDiffLink)
      }
    }
    dollarPathEndIndex = Math.max(dollarPathEndIndex, dollarPaths[0]?.rawEndIndex ?? 0)
    // A closer followed by prose may also be a literal filename; let the host settle that reading.
    if (parenthesizedRange && literalRange && literalRange.endIndex > range.endIndex) {
      const literalLink = toParsedTerminalFileLink(literalRange)
      if (literalLink) {
        spacedPaths.push(literalLink)
      }
    }
    // Why: a path inside an earlier path's word (`a!B/c`) shares its growth; regrowing would rescan the word.
    if (rawStart < grownWordEndIndex) {
      continue
    }
    const grown = growSpacedPathStartRanges(lineText, growthStarts)
    grownWordEndIndex = grown.wordEndIndex
    for (const spacedRange of grown.ranges) {
      const spacedLink = toParsedTerminalFileLink(spacedRange)
      if (spacedLink && !terminalFileLinkRangesOverlap(spacedRange, remote)) {
        spacedPaths.push(spacedLink)
      }
    }
  }
  return { paths, spacedPaths, repoRootPaths }
}

export type TerminalFileLinkReadings = {
  /** Paths as written: markdown destinations, file URIs, unspaced paths, bare filenames. */
  links: ParsedTerminalFileLink[]
  /** A path continued across the following words, cut before glued prose, or a Markdown destination with its backslashes kept; act on one only after the host finds it exists. */
  guesses: ParsedTerminalFileLink[]
  /** Guesses git printed relative to the repository root (diff headers, `--stat` and rename lines), not the cwd. */
  repoRootGuesses: ParsedTerminalFileLink[]
}

export function extractTerminalFileLinkReadings(
  lineText: string,
  windowsHost = false,
  options?: {
    trimmedLineStart?: boolean
    skipBareFilenames?: boolean
    numstatEnd?: number | undefined
  }
): TerminalFileLinkReadings {
  const markdown = detectTerminalMarkdownFileLinks(lineText)
  const text = markdown.remainingText
  const uriLinks = detectTerminalFileUriLinks(text)
  const remote = findRemoteTargetRanges(text)
  const { paths, spacedPaths, repoRootPaths } = detectLocalPathLinks(text, windowsHost, remote)
  const claimingLinks = [...markdown.links, ...uriLinks, ...paths]
  const claimed = mergeTerminalFileLinkRanges([
    ...claimingLinks.map(({ startIndex, endIndex }): [number, number] => [startIndex, endIndex]),
    ...remote
  ])
  // Quoted guesses use the spans of bare names to avoid offering duplicates.
  const quoted = detectQuotedSpacedPathRanges(text)
  const bare =
    options?.skipBareFilenames && quoted.length === 0
      ? { links: [], guesses: [] }
      : detectBareFilenameLinks(text, claimed, lineText, options?.trimmedLineStart !== true)
  const withLine = createTerminalLineSuffixReader(text)
  const gitText = text.slice(0, options?.numstatEnd)
  return {
    links: [...claimingLinks, ...bare.links].map(withLine).sort(byStart),
    guesses: [
      ...markdown.guesses,
      ...spacedPaths,
      ...bare.guesses,
      ...quotedPathLinks(quoted, remote, {
        claimingLinks,
        spacedPaths,
        ...bare
      })
    ].map(withLine),
    repoRootGuesses: [
      ...repoRootPaths,
      ...detectGitSinglePathLinks(gitText).filter(
        ({ startIndex, endIndex }) =>
          !remote.some(([start, end]) => start < endIndex && end > startIndex)
      ),
      ...detectGitBraceRenameLinks(gitText)
    ].map(withLine)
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
