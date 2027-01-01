import { isKnownExtensionlessFilename } from '../../file-links/extensionless-filenames'
import { PROSE_BOUNDARY_CHARS } from '../../text/prose-url-boundary'
import {
  detectTerminalFileLinkRanges,
  terminalFileLinkRangesOverlap,
  toParsedTerminalFileLink,
  trimGluedNonAsciiProse,
  type DetectedTerminalFileLinkRange
} from './terminal-file-link-detection-ranges'
import { readFortranColumnSuffix } from './terminal-file-link-line-suffix'
import { createLsListingMarkClassifier } from './terminal-ls-listing-line'
import { readGrepContextLineLinks } from './terminal-grep-context-line-link'
import type { ParsedTerminalFileLink, TerminalFileLinkReadings } from './terminal-links'

// Match VS Code separators except colon, which belongs to the existing line/column suffix parser.
const WORD_TOKEN_REGEX = new RegExp(
  String.raw`[^\s()[\]{}'",;<>|\x60\u2500${PROSE_BOUNDARY_CHARS}]+`,
  'gu'
)
// `报告（终稿）.md` or `为什么？.mp4` is one longer name, so the `.md` left over is no dotfile.
const MARK_BEFORE_EXTENSION = /(?![)\]}])[\p{Pe}\p{Pf}\uFF01\uFF1F]/u
const NON_ASCII_MARK = /[^\s!-~]/

const BARE_FILENAME_PATTERN = /^\.*[\p{L}\p{N}_$][\p{L}\p{N}\p{M}._+$-]*$/u
const BARE_LOCATION_BEFORE_CONTENT = /^([^:]+:\d+(?::\d+)?):/
const BARE_LINE_BEFORE_DOT_COLUMN = /^([^:]+):\d+(?=\.)/
// pytest names a test by node id (`test_x.py::TestA::test_b`); the part before `::` is its file.
const BARE_TEST_NODE_ID_FILE = /^([^:]+)::[A-Za-z_]/
// R prints `file#line` (`traceback()`, `debug at a.R#12:`); the line suffix reader takes the line.
const BARE_R_SOURCE_REFERENCE_FILE = /^([^:#]+\.[Rr])#\d+(?![\p{L}\p{N}_#])/u
const GNU_PROGRAM_BEFORE_LOCATION = /^[A-Za-z][\w-]+:(?=[^:]+:\d+(?::\d+)?$)/
const LS_MARK_AFTER_FILENAME = /[\p{L}\p{N}\p{M}][*@]$/u
const MAX_BARE_FILENAME_TOKEN_LENGTH = 120

function looksLikeFilename(token: string, allowExtensionless = false): boolean {
  if (token.length < 2 || token.length > 100) {
    return false
  }
  if (!BARE_FILENAME_PATTERN.test(token)) {
    return false
  }
  if (/^\p{N}+$/u.test(token) || /^\$+[\p{N}.]+$/u.test(token)) {
    return false
  }
  if (token.includes('.')) {
    return !/^[.$]+$/.test(token)
  }
  return allowExtensionless || isKnownExtensionlessFilename(token)
}

function readBareFilenameLink(
  range: DetectedTerminalFileLinkRange,
  allowExtensionless = false
): ParsedTerminalFileLink | null {
  const link = toParsedTerminalFileLink(range)
  return link && looksLikeFilename(link.pathText, allowExtensionless) ? link : null
}

function readBareFortranLinePrefix(
  token: string,
  lineText: string,
  tokenStartIndex: number
): string | undefined {
  const match = BARE_LINE_BEFORE_DOT_COLUMN.exec(token)
  return match &&
    readFortranColumnSuffix(match[1], lineText, tokenStartIndex + match[0].length) !== null
    ? match[0]
    : undefined
}

// grep prints `file:line:match`, gfortran before 5.0 `file:line.column:` and R `file#line`; test only the
// prefix against other paths.
function readBareLocationPrefix(
  range: DetectedTerminalFileLinkRange,
  lineText: string
): DetectedTerminalFileLinkRange | null {
  const token = range.text.slice(0, MAX_BARE_FILENAME_TOKEN_LENGTH + 1)
  const location =
    BARE_LOCATION_BEFORE_CONTENT.exec(token)?.[1] ??
    readBareFortranLinePrefix(token, lineText, range.startIndex) ??
    BARE_TEST_NODE_ID_FILE.exec(token)?.[1] ??
    BARE_R_SOURCE_REFERENCE_FILE.exec(token)?.[1]
  return location
    ? { text: location, startIndex: range.startIndex, endIndex: range.startIndex + location.length }
    : null
}

// Non-compiler GNU tools print `program:sourcefile:lineno: message` (psql, m4, troff).
function withoutGnuProgram(
  range: DetectedTerminalFileLinkRange
): DetectedTerminalFileLinkRange | null {
  const program =
    range.text.length <= MAX_BARE_FILENAME_TOKEN_LENGTH
      ? GNU_PROGRAM_BEFORE_LOCATION.exec(range.text)?.[0]
      : undefined
  return program
    ? {
        text: range.text.slice(program.length),
        startIndex: range.startIndex + program.length,
        endIndex: range.endIndex
      }
    : null
}

// `ls -F` (Ubuntu's `ll`) marks an executable `run.sh*` and a symlink `link.txt@`; it never prints a
// location, so a marked `notes.txt:3:5*` keeps its grep reading.
function withoutLsMark(range: DetectedTerminalFileLinkRange): DetectedTerminalFileLinkRange | null {
  if (!LS_MARK_AFTER_FILENAME.test(range.text)) {
    return null
  }
  const text = range.text.slice(0, -1)
  return BARE_FILENAME_PATTERN.test(text)
    ? { text, startIndex: range.startIndex, endIndex: range.endIndex - 1 }
    : null
}

// Reject obvious prose before filesystem probes while retaining common extensionless project filenames.
export function detectBareFilenameLinks(
  lineText: string,
  claimedRanges: readonly [number, number][],
  sourceLineText = lineText,
  allowLsExtensionless = true
): Pick<TerminalFileLinkReadings, 'links' | 'guesses'> {
  const links: ParsedTerminalFileLink[] = []
  const guesses: ParsedTerminalFileLink[] = []
  const classifyLsMark = createLsListingMarkClassifier(sourceLineText, allowLsExtensionless)
  for (const range of detectTerminalFileLinkRanges(lineText, WORD_TOKEN_REGEX)) {
    if (range.text[0] === '.' && MARK_BEFORE_EXTENSION.test(lineText[range.startIndex - 1] ?? '')) {
      continue
    }
    const claimed = terminalFileLinkRangesOverlap(range, claimedRanges)
    // A claim from the token's first character also covers any grep location prefix.
    if (
      claimed &&
      terminalFileLinkRangesOverlap({ ...range, endIndex: range.startIndex + 1 }, claimedRanges)
    ) {
      continue
    }
    if (range.startIndex === 0) {
      const word = range.text.slice(0, MAX_BARE_FILENAME_TOKEN_LENGTH)
      for (const candidate of readGrepContextLineLinks(word)) {
        if (
          looksLikeFilename(candidate.pathText) &&
          !terminalFileLinkRangesOverlap(
            { ...candidate, text: candidate.displayText },
            claimedRanges
          )
        ) {
          guesses.push(candidate)
        }
      }
    }
    // Bound bare-file candidates before parsing; unbroken terminal blobs must not block hover interaction.
    if (!claimed && range.text.length <= MAX_BARE_FILENAME_TOKEN_LENGTH) {
      const unglued = trimGluedNonAsciiProse(range)
      const marked = unglued ? null : withoutLsMark(range)
      const markStatus = marked ? classifyLsMark(range) : 'allow-known'
      const candidate = unglued ?? (markStatus === 'reject' ? null : marked) ?? range
      const link = readBareFilenameLink(
        candidate,
        marked !== null && !marked.text.includes('.') && markStatus === 'allow-extensionless'
      )
      if (link) {
        // In grep's `a.md:12:3个，共5` the location before the mark shows where the name ends.
        const glued =
          unglued && (link.line === null || !NON_ASCII_MARK.test(lineText[range.endIndex] ?? ''))
        // `console.log를` and `$` names are ambiguous; only the host's existence check may make them links.
        const readings = glued || link.pathText.includes('$') ? guesses : links
        // That location's last number may start the matched text (`3个`), so it is no column; `#L12C3` is.
        const mayEndInText = unglued && !glued && !link.displayText.includes('#')
        readings.push(mayEndInText ? { ...link, column: null } : link)
        continue
      }
    }

    const prefix = readBareLocationPrefix(range, lineText) ?? withoutGnuProgram(range)
    if (!prefix || (claimed && terminalFileLinkRangesOverlap(prefix, claimedRanges))) {
      continue
    }
    const link = readBareFilenameLink(prefix)
    // A grep or gfortran prefix counts only with a line; a node id's file prefix has no location.
    if (link && (link.line !== null || link.displayText === link.pathText)) {
      const readings = link.pathText.includes('$') ? guesses : links
      readings.push(link)
    }
  }
  return { links, guesses }
}
