import { hasPathSeparator, ROOTED_PATH_START_PATTERN } from './terminal-file-link-detection-ranges'
import { TERMINAL_LINE_HASH_FRAGMENT } from './terminal-file-url-target'
import type { TerminalLinkBufferLine } from './terminal-link-buffer'

export type HardWrappedPathFragmentRow = {
  text: string
  sourceText: string
  columns: number[]
  isWrapped: boolean
  lineLength: number
}

const HARD_WRAPPED_PATH_CHAR_SOURCE = String.raw`[\p{L}\p{N}\p{M}._~@%+=:,/\\()-]`
// Why: `#` stays in `C#` folders like `LOCAL_PATH_FOLDER_MARK`, while anchors (`on.tsx#anchor`) still end a wrapped path.
const HARD_WRAPPED_FOLDER_HASH_SOURCE = String.raw`(?<=(?:^|[^\p{L}\p{N}\p{M}._-])[CFJQ])#(?=[\\/]|$)`
const HARD_WRAPPED_FOLDER_HASH_STICKY = new RegExp(HARD_WRAPPED_FOLDER_HASH_SOURCE, 'uy')
const HARD_WRAPPED_PATH_FRAGMENT_PATTERN = new RegExp(
  `^(?:${HARD_WRAPPED_PATH_CHAR_SOURCE}|${HARD_WRAPPED_FOLDER_HASH_SOURCE})+$`,
  'u'
)
const HARD_WRAPPED_PATH_START_PATTERN = new RegExp(
  String.raw`(?:^|[\s•*>(-])(?:~|[A-Za-z]:|(?<![\p{L}\p{N}\p{M}._-])[CFJQ]#|[\p{L}\p{N}\p{M}._-]+)?[\\/](?:${HARD_WRAPPED_PATH_CHAR_SOURCE}|${HARD_WRAPPED_FOLDER_HASH_SOURCE})*$`,
  'u'
)
const HARD_WRAPPED_PATH_CHAR_PATTERN = new RegExp(`^${HARD_WRAPPED_PATH_CHAR_SOURCE}$`, 'u')
const TERMINAL_LINE_HASH_FRAGMENT_STICKY = new RegExp(TERMINAL_LINE_HASH_FRAGMENT, 'uy')

export function isHardWrappedPathFragment(text: string): boolean {
  return HARD_WRAPPED_PATH_FRAGMENT_PATTERN.test(text) && /[\p{L}\p{N}]/u.test(text)
}

function isFolderHashAt(text: string, index: number): boolean {
  HARD_WRAPPED_FOLDER_HASH_STICKY.lastIndex = index
  return HARD_WRAPPED_FOLDER_HASH_STICKY.test(text)
}

// Give the folder hash lookbehind its missing characters without changing buffer columns.
export function hardWrappedFragmentText(previous: string, text: string): string {
  if (text[0] !== '#' && text[1] !== '#') {
    return text
  }
  // Slice up to 4 UTF-16 units so 1–2 trailing code points stay intact across surrogate pairs.
  const prefix =
    (text[0] === '#' ? /[\s\S]{1,2}$/u : /[\s\S]$/u).exec(previous.slice(-4))?.[0] ?? ''
  const fragment = prefix + text
  const hashIndex = prefix.length + (text[0] === '#' ? 0 : 1)
  if (isFolderHashAt(fragment, hashIndex)) {
    return fragment
  }
  return /^[CFJQ]#(?:[\\/]|$)/.test(text) && /[\p{L}\p{N}\p{M}._-]$/u.test(prefix) ? fragment : text
}

function isHardWrappedPathCharAt(text: string, start: number, end: number): boolean {
  if (text.slice(start, end) !== '#') {
    return HARD_WRAPPED_PATH_CHAR_PATTERN.test(text.slice(start, end))
  }
  return isFolderHashAt(text, start)
}

export function isIncompleteHardWrappedPathStart(text: string): boolean {
  // Allow a row to end at a root/drive/relative prefix before the next row supplies the path name.
  return /^(?:(?:\.{1,2}|~)?[/\\]|[A-Za-z]:)$/.test(text)
}

export function isHardWrappedPathContinuation(text: string): boolean {
  return isHardWrappedPathFragment(text) || isIncompleteHardWrappedPathStart(text)
}

const FILE_LISTING_ROWS = 8
// One wrapped path can repeat a folder too: `node_modules` nests in itself, and other repeats end their rows in a separator.
const LISTED_FILE_FOLDER_PATTERN =
  /^(?:[A-Za-z]:)?[\\/]?(?!node_modules[\\/])[^\\/]+[\\/](?=.*[^\\/]$)/

/** Joining the rows of a file listing costs rows² host checks and finds no file. */
export function isFileListing(rows: { row: HardWrappedPathFragmentRow }[]): boolean {
  if (rows.length !== FILE_LISTING_ROWS) {
    return false
  }
  const firstFolder = LISTED_FILE_FOLDER_PATTERN.exec(rows[0].row.text)?.[0]
  return (
    firstFolder !== undefined &&
    rows.every(({ row }) => LISTED_FILE_FOLDER_PATTERN.exec(row.text)?.[0] === firstFolder)
  )
}

export function canStartHardWrappedPath(text: string): boolean {
  if (!hasPathSeparator(text)) {
    return false
  }
  if (isHardWrappedPathFragment(text)) {
    return true
  }
  return HARD_WRAPPED_PATH_START_PATTERN.test(text)
}

// A completed label (path) must not absorb the next row. Literal names like docs/notes(1) can continue.
export function isClosedPathWrapper(text: string): boolean {
  if (!text.endsWith(')')) {
    return false
  }
  let depth = 0
  for (let i = text.length - 1; i >= 0; i--) {
    if (text[i] === ')') {
      depth++
    } else if (text[i] === '(') {
      depth--
      if (depth === 0) {
        return (
          !hasPathSeparator(text.slice(0, i)) ||
          /[\s:]/.test(text[i - 1]) ||
          ROOTED_PATH_START_PATTERN.test(text.slice(i + 1))
        )
      }
    }
  }
  return true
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
  while (startIndex > 0) {
    const previous = startIndex - ((row.text.codePointAt(startIndex - 2) ?? 0) > 0xffff ? 2 : 1)
    if (!isHardWrappedPathCharAt(row.text, previous, startIndex)) {
      break
    }
    startIndex = previous
  }
  const suffix = sliceHardWrappedPathFragmentRow(row, startIndex, row.text.length)
  return isIncompleteHardWrappedPathStart(suffix.text) ||
    (hasPathSeparator(suffix.text) && isHardWrappedPathFragment(suffix.text))
    ? suffix
    : null
}

export function getHardWrappedPathPrefix(
  row: HardWrappedPathFragmentRow,
  fragmentText: string
): HardWrappedPathFragmentRow | null {
  const offset = fragmentText.length - row.text.length
  let endIndex = offset
  for (const character of row.text) {
    if (!isHardWrappedPathCharAt(fragmentText, endIndex, endIndex + character.length)) {
      break
    }
    endIndex += character.length
  }
  return endIndex > offset && isHardWrappedPathContinuation(fragmentText.slice(0, endIndex))
    ? sliceHardWrappedPathFragmentRow(row, 0, endIndex - offset)
    : null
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
