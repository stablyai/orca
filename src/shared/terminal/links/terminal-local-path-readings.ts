import {
  hasPathSeparator,
  trimTerminalPathBoundaryPunctuation,
  type DetectedTerminalFileLinkRange
} from './terminal-file-link-detection-ranges'

const PATH_WORD_CHAR = String.raw`[\p{L}\p{N}\p{M}._-]`
const RELATIVE_WORD_ROOT = String.raw`${PATH_WORD_CHAR}+[\\/]`
// Why: relative paths starting with a language folder (`C#/Program.cs`, `F#\App.fs`) carry `#` in their first segment, matching `LOCAL_PATH_FOLDER_MARK`.
const LANGUAGE_FOLDER_ROOT = String.raw`(?<!${PATH_WORD_CHAR})[CFJQ]#[\\/]`
// Why an ASCII boundary: `psql:/a.sql:12` ends a word in `l:`, not drive L; CJK prose (`见C:\a.ts`) still starts a drive.
const ASCII_WORD_CHAR = '[A-Za-z0-9_]'
export const LOCAL_PATH_ROOTS = String.raw`~[\\/]|[\\/]|\.{1,2}[\\/]|(?<!${ASCII_WORD_CHAR})[A-Za-z]:[\\/]|${LANGUAGE_FOLDER_ROOT}|${RELATIVE_WORD_ROOT}`

// Skip long non-path words in one match, leaving the last character for a drive like 见C:\.
export const SKIP_NON_PATH_WORD = String.raw`${PATH_WORD_CHAR}{32,}(?=${PATH_WORD_CHAR})`

const SCOPE_MARK_BOUNDARY_PATTERN = /[\s\p{Ps}\p{Pi}"'`]/u
// Why: a scope is a word name; rooted ranges after `@` (`@/lib/u` aliases, `@./x`, `@C:\x`) are never scoped packages.
const SCOPE_NAME_ROOT_REGEX = new RegExp(String.raw`^(?!\.)${RELATIVE_WORD_ROOT}`, 'u')

export function readScopedPackageRange(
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

const GO_CAPITAL_ESCAPE_REGEX = /!(?=[a-z])/

// Why: loader chains (`cjs.js!src/a.css`), plugin suffixes (`a.css!css`) and prose (`out.txt!done`) glue `!` + lowercase like a Go escape; the host keeps the reading that exists.
export function readGoEscapeSplitRanges(
  range: DetectedTerminalFileLinkRange
): DetectedTerminalFileLinkRange[] {
  const pieces = range.text.split(GO_CAPITAL_ESCAPE_REGEX)
  if (pieces.length === 1) {
    return []
  }
  const ranges: DetectedTerminalFileLinkRange[] = []
  let pieceStart = range.startIndex
  for (const piece of pieces) {
    const pieceRange = trimTerminalPathBoundaryPunctuation(piece, pieceStart)
    if (pieceRange && hasPathSeparator(pieceRange.text)) {
      ranges.push(pieceRange)
    }
    pieceStart += piece.length + 1
  }
  return ranges
}

const WORD_GLUED_DRIVE_PATTERN = new RegExp(String.raw`^${ASCII_WORD_CHAR}[A-Za-z]:[\\/]$`)

// Why: a flag can glue onto a drive (`-IC:\include\a.h`), so the `X:` the root boundary skipped stays a reading the host settles.
// An earlier match's `X:` (`/usr/bin:/bin`) is a list separator, not a skipped drive.
export function readWordGluedDriveRange(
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
