import { TERMINAL_LINE_HASH_FRAGMENT } from './terminal-file-url-target'
import type { TerminalLinkBufferLine } from './terminal-link-buffer'

export type HardWrappedPathFragmentRow = {
  text: string
  sourceText: string
  columns: number[]
  isWrapped: boolean
  lineLength: number
}

// Why Unicode: folder and file names are often not ASCII (Korean, Japanese, accented Latin).
const HARD_WRAPPED_PATH_FRAGMENT_PATTERN = /^[\p{L}\p{M}\p{N}._~@%+=:,/\\-]+$/u
const TERMINAL_LINE_HASH_FRAGMENT_STICKY = new RegExp(TERMINAL_LINE_HASH_FRAGMENT, 'uy')

export function isHardWrappedPathFragment(text: string): boolean {
  return HARD_WRAPPED_PATH_FRAGMENT_PATTERN.test(text) && /[\p{L}\p{N}]/u.test(text)
}

export function isIncompleteHardWrappedPathStart(text: string): boolean {
  // Allow a row to end at a root/drive/relative prefix before the next row supplies the path name.
  return /^(?:[/\\]|\.{1,2}\/|~\/|[A-Za-z]:)$/.test(text)
}

export function isHardWrappedPathContinuation(text: string): boolean {
  return isHardWrappedPathFragment(text) || isIncompleteHardWrappedPathStart(text)
}

export function canStartHardWrappedPath(text: string): boolean {
  if (!isHardWrappedPathFragment(text)) {
    return /(?:^|[\s•*>-])(?:\/|\.{1,2}\/|[\p{L}\p{M}\p{N}._-]+\/)[\p{L}\p{M}\p{N}._~@%+=:,/\\-]*$/u.test(
      text
    )
  }

  return /(?:\/|\\)/.test(text)
}

function sliceHardWrappedPathFragmentRow(
  row: HardWrappedPathFragmentRow,
  startIndex: number,
  endIndex: number
): HardWrappedPathFragmentRow {
  return {
    ...row,
    text: row.text.slice(startIndex, endIndex),
    columns: row.columns.slice(startIndex, endIndex + 1)
  }
}

export function getHardWrappedPathSuffix(
  row: HardWrappedPathFragmentRow
): HardWrappedPathFragmentRow | null {
  let startIndex = row.text.length
  while (startIndex > 0 && HARD_WRAPPED_PATH_FRAGMENT_PATTERN.test(row.text[startIndex - 1])) {
    startIndex--
  }
  const suffix = sliceHardWrappedPathFragmentRow(row, startIndex, row.text.length)
  return isHardWrappedPathContinuation(suffix.text) ? suffix : null
}

export function getHardWrappedPathPrefix(
  row: HardWrappedPathFragmentRow
): HardWrappedPathFragmentRow | null {
  let endIndex = 0
  while (
    endIndex < row.text.length &&
    HARD_WRAPPED_PATH_FRAGMENT_PATTERN.test(row.text[endIndex])
  ) {
    endIndex++
  }
  const prefix = sliceHardWrappedPathFragmentRow(row, 0, endIndex)
  return isHardWrappedPathContinuation(prefix.text) ? prefix : null
}

/** Extends a closing row's path prefix over a whole `#L10` fragment that directly follows it. */
export function withHardWrappedLineHashFragment(
  row: HardWrappedPathFragmentRow,
  prefix: HardWrappedPathFragmentRow,
  nextLine: TerminalLinkBufferLine | undefined
): HardWrappedPathFragmentRow {
  TERMINAL_LINE_HASH_FRAGMENT_STICKY.lastIndex = prefix.text.length
  if (!TERMINAL_LINE_HASH_FRAGMENT_STICKY.test(row.text)) {
    return prefix
  }
  const fragmentEnd = TERMINAL_LINE_HASH_FRAGMENT_STICKY.lastIndex
  // Why: a fragment at the row end may go on in a soft-wrapped next row (`#L10` + `abc)`).
  return fragmentEnd === row.text.length && nextLine?.isWrapped
    ? prefix
    : sliceHardWrappedPathFragmentRow(row, 0, fragmentEnd)
}
