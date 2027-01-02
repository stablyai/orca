import { decodeGitCQuotedPath } from '../../text/git-cquoted-path'
import { FILE_SECTION_START, isFileHeaderPair } from './native-chat-diff'
import { MAX_EDIT_LINES, splitEditContent, type NativeChatEditLine } from './native-chat-edit-model'

const HUNK_RANGES = /^@@+ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

type UnifiedPatchLines = {
  lines: NativeChatEditLine[]
  /** True only when every hunk carried real `@@` ranges. */
  lineNumbersKnown: boolean
  /** The patch text was clipped before it became rows. */
  truncated: boolean
}

/** Use real @@ ranges for file line numbers. Bare context anchors leave rows unnumbered rather than falsely starting at one.
 * implicitFirstHunk admits headerless initial chunks with unknown positions. */
export function editLinesFromUnifiedPatch(
  text: string,
  options?: { implicitFirstHunk?: boolean }
): UnifiedPatchLines | null {
  const lines: NativeChatEditLine[] = []
  const metadata = visitUnifiedPatch(
    text,
    (kind, raw, oldLineNumber, newLineNumber) => {
      lines.push({ kind, text: raw, oldLineNumber, newLineNumber })
    },
    options
  )
  return metadata ? { lines, ...metadata } : null
}

/** Counts the same capped rows as a card without allocating its line models. */
export function summarizeUnifiedPatch(text: string): {
  added: number
  removed: number
  truncated: boolean
} | null {
  let added = 0
  let removed = 0
  let rowCount = 0
  const metadata = visitUnifiedPatch(text, (kind) => {
    rowCount += 1
    if (rowCount <= MAX_EDIT_LINES) {
      added += Number(kind === 'add')
      removed += Number(kind === 'del')
    }
  })
  return metadata
    ? { added, removed, truncated: metadata.truncated || rowCount > MAX_EDIT_LINES }
    : null
}

function visitUnifiedPatch(
  text: string,
  visit: (
    kind: NativeChatEditLine['kind'],
    text: string,
    oldLineNumber: number | null,
    newLineNumber: number | null
  ) => void,
  options?: { implicitFirstHunk?: boolean }
): Omit<UnifiedPatchLines, 'lines'> | null {
  const source = splitEditContent(text)
  const rows = source.lines
  let rowCount = 0
  let lastWasGap = false
  let oldNo: number | null = null
  let newNo: number | null = null
  let sawHunk = options?.implicitFirstHunk === true
  let ranged = true
  let inHunk = sawHunk

  for (let index = 0; index < rows.length; index += 1) {
    const raw = rows[index] ?? ''
    if (raw.startsWith('@@')) {
      const match = HUNK_RANGES.exec(raw)
      oldNo = match ? Number(match[1]) : null
      newNo = match ? Number(match[3]) : null
      if (rowCount > 0 && !lastWasGap) {
        visit('gap', '', null, null)
        rowCount += 1
        lastWasGap = true
      }
      sawHunk = true
      inHunk = true
      continue
    }
    if (raw.startsWith('\\')) {
      continue
    }
    if (!inHunk && isFileHeaderPair(rows, index)) {
      index += 1
      continue
    }
    if (FILE_SECTION_START.test(raw)) {
      inHunk = false
      continue
    }
    if (!inHunk) {
      continue
    }
    ranged &&= oldNo !== null || newNo !== null
    rowCount += 1
    lastWasGap = false
    if (raw.startsWith('+')) {
      visit('add', raw.slice(1), null, newNo)
      newNo = newNo === null ? null : newNo + 1
    } else if (raw.startsWith('-')) {
      visit('del', raw.slice(1), oldNo, null)
      oldNo = oldNo === null ? null : oldNo + 1
    } else {
      visit('context', raw.startsWith(' ') ? raw.slice(1) : raw, oldNo, newNo)
      oldNo = oldNo === null ? null : oldNo + 1
      newNo = newNo === null ? null : newNo + 1
    }
  }
  return sawHunk && rowCount > 0 ? { lineNumbersKnown: ranged, truncated: source.truncated } : null
}

const GIT_DIFF_HEADER = 'diff --git '
const GIT_FILE_MODE = /^(new|deleted) file mode [0-7]{6}$/

export type UnifiedPatchSection = {
  /** Null when the patch text named no file, leaving it to the caller. */
  path: string | null
  oldPath: string | null
  changeKind: 'added' | 'deleted' | 'edited' | 'renamed'
  /** Opened by a `diff --git` line rather than by text that merely looks like file headers. */
  fromGitHeader: boolean
  body: string
}

type Section = {
  rows: string[]
  oldPath: string | null
  newPath: string | null
  named: boolean
  /** A `--- `/`+++ ` pair already named this section, so the next one is a new file. */
  hasHeaderPair: boolean
  /** Only a `diff --git` header states both sides of a move as such. A bare
   *  pair with differing paths is just as likely two directories compared. */
  fromGitHeader: boolean
}

/** One section per file; otherwise multi-file patches would place every row/number under the first filename. */
export function unifiedPatchSections(text: string): {
  sections: UnifiedPatchSection[]
  truncated: boolean
} {
  const source = splitEditContent(text)
  const rows = source.lines
  const sections: Section[] = []
  let current: Section | null = null
  let inHunk = false
  let oldRemaining = 0
  let newRemaining = 0

  const open = (): Section => {
    const section: Section = {
      rows: [],
      oldPath: null,
      newPath: null,
      named: false,
      hasHeaderPair: false,
      fromGitHeader: false
    }
    sections.push(section)
    return section
  }

  for (let index = 0; index < rows.length; index += 1) {
    const raw = rows[index] ?? ''
    if (raw.startsWith(GIT_DIFF_HEADER)) {
      const paths = gitHeaderPaths(rows, index)
      current = open()
      current.oldPath = paths.oldPath
      current.newPath = paths.newPath
      current.named = true
      current.fromGitHeader = true
      inHunk = false
      continue
    }
    // A removed "-- " and added "++ " can be the last two rows before the next @@.
    // Without ranges, keep using the following @@ to identify bare file headers.
    const pairCompletesHunk =
      oldRemaining === 1 &&
      newRemaining === 1 &&
      (current?.fromGitHeader === true || !headerPairNamesOneFile(rows, index))
    if (
      isFileHeaderPair(rows, index) &&
      (!inHunk || (!pairCompletesHunk && (rows[index + 2] ?? '').startsWith('@@')))
    ) {
      // First pair names the current diff --git section; later pairs open files in header-only patches.
      if (!current || current.hasHeaderPair) {
        current = open()
      }
      current.oldPath = sourceHeaderPath(rows[index] ?? '')
      current.newPath = sourceHeaderPath(rows[index + 1] ?? '')
      current.named = true
      current.hasHeaderPair = true
      inHunk = false
      index += 1
      continue
    }
    if (raw.startsWith('@@')) {
      inHunk = true
      const ranges = HUNK_RANGES.exec(raw)
      oldRemaining = ranges ? Number(ranges[2] ?? 1) : 0
      newRemaining = ranges ? Number(ranges[4] ?? 1) : 0
    } else if (FILE_SECTION_START.test(raw)) {
      inHunk = false
    } else if (inHunk && !raw.startsWith('\\')) {
      if (!raw.startsWith('+')) {
        oldRemaining -= 1
      }
      if (!raw.startsWith('-')) {
        newRemaining -= 1
      }
    }
    current ??= open()
    current.rows.push(raw)
  }

  return {
    sections: sections.map((section) => ({
      path: section.newPath ?? section.oldPath,
      oldPath: sectionChangeKind(section) === 'renamed' ? section.oldPath : null,
      changeKind: sectionChangeKind(section),
      fromGitHeader: section.fromGitHeader,
      body: section.rows.join('\n')
    })),
    truncated: source.truncated
  }
}

function sectionChangeKind(section: Section): UnifiedPatchSection['changeKind'] {
  if (!section.named) {
    return 'edited'
  }
  if (section.newPath === null) {
    return 'deleted'
  }
  if (section.oldPath === null) {
    return 'added'
  }
  if (section.oldPath === section.newPath) {
    return 'edited'
  }
  // Only explicit Git headers prove moves; bare differing paths may compare directories.
  return section.fromGitHeader ? 'renamed' : 'edited'
}

/** One path on both sides, or none on one, is a file header even when the hunk counts are off. */
function headerPairNamesOneFile(rows: readonly string[], index: number): boolean {
  const oldPath = sourceHeaderPath(rows[index] ?? '')
  const newPath = sourceHeaderPath(rows[index + 1] ?? '')
  return oldPath === null || newPath === null || oldPath === newPath
}

/** `--- a/<path>` / `+++ b/<path>`, where the absent side is `/dev/null` and a
 *  trailing tab introduces the timestamp some producers append. */
function sourceHeaderPath(line: string): string | null {
  const value = line.slice(4)
  const tab = value.indexOf('\t')
  return patchHeaderPath(tab === -1 ? value.trim() : value.slice(0, tab))
}

function patchHeaderPath(value: string): string | null {
  const path = decodeGitCQuotedPath(value)
  return path === '' || path === '/dev/null' ? null : path.replace(/^[ab]\//, '')
}

function gitPathSeparator(paths: string, rows: readonly string[], index: number): number {
  // Git escapes embedded quotes. Spaces and even ' b/' can occur inside a quoted path.
  const quotedDestination = paths.indexOf(' "b/')
  if (quotedDestination !== -1) {
    return quotedDestination
  }
  if (paths.startsWith('"')) {
    return paths.lastIndexOf('" b/') + 1
  }
  const last = paths.lastIndexOf(' b/')
  if (last <= 0 || !paths.startsWith('a/') || paths.indexOf(' b/') === last) {
    return last
  }

  // Unquoted paths may contain the separator. Trust rename metadata only if it reproduces the header.
  const next = rows[index + 1] ?? ''
  const modeChange =
    /^old mode [0-7]{6}$/.test(next) && /^new mode [0-7]{6}$/.test(rows[index + 2] ?? '')
  const similarity = index + (modeChange ? 3 : 1)
  if (/^similarity index (?:100|\d{1,2})%$/.test(rows[similarity] ?? '')) {
    const from = /^rename from (.+)$/s.exec(rows[similarity + 1] ?? '')?.[1]
    const to = /^rename to (.+)$/s.exec(rows[similarity + 2] ?? '')?.[1]
    if (from && to && paths === `a/${from} b/${to}`) {
      return from.length + 2
    }
  } else if (
    modeChange ||
    GIT_FILE_MODE.test(next) ||
    /^index [0-9a-f]+\.\.[0-9a-f]+(?: [0-7]{6})?$/.test(next)
  ) {
    const middle = (paths.length - 1) / 2
    if (
      Number.isInteger(middle) &&
      paths.startsWith(' b/', middle) &&
      paths.slice(2, middle) === paths.slice(middle + 3)
    ) {
      return middle
    }
  }
  return last
}

function gitHeaderPaths(
  rows: readonly string[],
  index: number
): { oldPath: string | null; newPath: string | null } {
  const rest = (rows[index] ?? '').slice(GIT_DIFF_HEADER.length)
  const split = gitPathSeparator(rest, rows, index)
  if (split <= 0) {
    return { oldPath: null, newPath: null }
  }
  const oldPath = patchHeaderPath(rest.slice(0, split))
  const newPath = patchHeaderPath(rest.slice(split + 1))
  const mode = oldPath === newPath && GIT_FILE_MODE.exec(rows[index + 1] ?? '')?.[1]
  return {
    oldPath: mode === 'new' ? null : oldPath,
    newPath: mode === 'deleted' ? null : newPath
  }
}

/** Rows for a whole-file add or delete, which legitimately number from 1. */
export function editLinesFromWholeFile(
  content: string,
  kind: 'add' | 'del'
): { lines: NativeChatEditLine[]; truncated: boolean } {
  const body = splitEditContent(content)
  return {
    lines: body.lines.map((text, index) => ({
      kind,
      text,
      oldLineNumber: kind === 'del' ? index + 1 : null,
      newLineNumber: kind === 'add' ? index + 1 : null
    })),
    truncated: body.truncated
  }
}
