import { countLinesLikeSplit } from '../../source-control/diff/large-diff-render-limit'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'

export type NativeChatDiffLineKind = 'add' | 'del' | 'context' | 'meta'

export type NativeChatDiffLine = {
  kind: NativeChatDiffLineKind
  text: string
}

/** Tools whose call carries the edit itself, so its row is a file change. */
export const EDIT_TOOL_NAMES = new Set(['Edit', 'MultiEdit', 'Write', 'str_replace', 'apply_patch'])
const MAX_DIFF_CHARS = 32_000
const DEFAULT_MAX_DIFF_LINES = 120
const DIFF_TRUNCATED_LINE: NativeChatDiffLine = {
  kind: 'meta',
  text: '… diff truncated …'
}

const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/
/** Exclude ---/+++ from section markers: inside hunks they can be removed/added content (e.g. -- comment). Use isFileHeaderPair outside hunks. */
export const FILE_SECTION_START =
  /^(?:diff |index |old mode |new mode |new file mode |deleted file mode |similarity index |dissimilarity index |rename |copy |Binary files )/
// Markdown thematic break or YAML document separator, not a marker.
const BARE_RULE = /^(?:-{3,}|\+{3,})$/

type DiffStructure = {
  /** Lines that are structure rather than content, so they never count as add/del. */
  metaIndices: Set<number>
  /** The text carries a hunk header or `diff --git`, so it is provably a diff. */
  isStructuredDiff: boolean
}

/** Recognize adjacent --- old / +++ new headers only outside hunks; a single --- prefix can be removed -- comment or --i content. */
export function isFileHeaderPair(lines: readonly string[], index: number): boolean {
  return (lines[index] ?? '').startsWith('--- ') && (lines[index + 1] ?? '').startsWith('+++ ')
}

/** Locates the file headers and rules that are structure rather than content. */
function scanDiffStructure(lines: string[], headerLineIndices: ReadonlySet<number>): DiffStructure {
  const metaIndices = new Set<number>()
  let isStructuredDiff = false
  let inHunk = false
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (headerLineIndices.has(index)) {
      metaIndices.add(index)
      inHunk = false
      continue
    }
    if (line.startsWith('@@')) {
      inHunk = true
      isStructuredDiff ||= HUNK_HEADER.test(line)
      continue
    }
    if (FILE_SECTION_START.test(line)) {
      inHunk = false
      isStructuredDiff ||= line.startsWith('diff --git ')
      continue
    }
    // Only marker lines can be a header or a rule; skip context and prose early.
    if (inHunk || !(line.startsWith('-') || line.startsWith('+'))) {
      continue
    }
    if (BARE_RULE.test(line)) {
      metaIndices.add(index)
      continue
    }
    if (isFileHeaderPair(lines, index)) {
      metaIndices.add(index)
      metaIndices.add(index + 1)
      index += 1
    }
  }
  return { metaIndices, isStructuredDiff }
}

function toLines(value: unknown, maxLines: number): { lines: string[]; truncated: boolean } {
  if (typeof value !== 'string') {
    return { lines: [], truncated: false }
  }
  const clipped = sliceAtCodeUnitLimit(value, MAX_DIFF_CHARS)
  const lines = clipped.split('\n', maxLines + 1)
  const truncated = value.length > MAX_DIFF_CHARS || lines.length > maxLines
  const bounded = lines.slice(0, maxLines)
  if (!truncated && bounded.at(-1) === '') {
    bounded.pop()
  }
  return { lines: bounded, truncated }
}

type PatchText = {
  text: string
  /** Line indices of the ---/+++ headers written for each change, known to be headers rather than content. */
  headerLineIndices: ReadonlySet<number>
}

const NO_HEADER_LINES: ReadonlySet<number> = new Set()

function patchTextFromToolInput(
  value: Record<string, unknown>,
  maxLines: number
): PatchText | null {
  if (typeof value.patch === 'string') {
    return { text: value.patch, headerLineIndices: NO_HEADER_LINES }
  }
  if (typeof value.diff === 'string') {
    return { text: value.diff, headerLineIndices: NO_HEADER_LINES }
  }
  if (!Array.isArray(value.changes)) {
    return null
  }
  const sections: string[] = []
  const headerLineIndices = new Set<number>()
  let length = 0
  let sectionStartLine = 0
  for (const entry of value.changes) {
    if (typeof entry !== 'object' || entry === null) {
      continue
    }
    const change = entry as Record<string, unknown>
    if (typeof change.diff !== 'string') {
      continue
    }
    const path = typeof change.path === 'string' ? change.path : 'file'
    const kind =
      typeof change.kind === 'object' && change.kind !== null
        ? (change.kind as Record<string, unknown>)
        : null
    const nextPath = kind && typeof kind.move_path === 'string' ? kind.move_path : path
    const section = `--- ${path}\n+++ ${nextPath}\n${change.diff}`
    // Headers past the line cap are never shown, so their lines need no counting.
    const showsHeader = sectionStartLine < maxLines
    if (showsHeader) {
      headerLineIndices.add(sectionStartLine).add(sectionStartLine + 1)
    }
    length += section.length + (sections.length > 0 ? 1 : 0)
    sections.push(section)
    // Keep the extra character that tells toLines the diff was truncated.
    if (length > MAX_DIFF_CHARS) {
      break
    }
    if (showsHeader) {
      sectionStartLine += 2 + countLinesLikeSplit(change.diff)
    }
  }
  return sections.length > 0 ? { text: sections.join('\n'), headerLineIndices } : null
}

export function diffFromToolCall(
  name: string,
  input: unknown,
  maxLines = DEFAULT_MAX_DIFF_LINES
): NativeChatDiffLine[] | null {
  if (!EDIT_TOOL_NAMES.has(name) || typeof input !== 'object' || input === null) {
    return null
  }
  const value = input as Record<string, unknown>
  const patchText = patchTextFromToolInput(value, maxLines)
  if (patchText !== null) {
    return diffFromText(patchText.text, maxLines, patchText.headerLineIndices)
  }
  const oldLines = toLines(value.old_string ?? value.oldString ?? value.old, maxLines)
  const newLines = toLines(
    value.new_string ?? value.newString ?? value.new ?? value.content ?? value.file_text,
    maxLines
  )
  const deleted = oldLines.lines.map((text): NativeChatDiffLine => ({ kind: 'del', text }))
  const added = newLines.lines.map((text): NativeChatDiffLine => ({ kind: 'add', text }))
  if (deleted.length === 0 && added.length === 0) {
    return null
  }
  const path = value.file_path ?? value.path
  const prefix: NativeChatDiffLine[] =
    typeof path === 'string' ? [{ kind: 'meta', text: path }] : []
  const combined = [...prefix, ...deleted, ...added]
  const truncated = oldLines.truncated || newLines.truncated || combined.length > maxLines
  return truncated ? [...combined.slice(0, maxLines - 1), DIFF_TRUNCATED_LINE] : combined
}

export function diffFromText(
  text: string,
  maxLines = DEFAULT_MAX_DIFF_LINES,
  headerLineIndices: ReadonlySet<number> = NO_HEADER_LINES
): NativeChatDiffLine[] | null {
  if (text.length === 0) {
    return null
  }
  const bounded = toLines(text, maxLines)
  const { metaIndices, isStructuredDiff } = scanDiffStructure(bounded.lines, headerLineIndices)
  let added = 0
  let removed = 0
  const lines = bounded.lines.map((line, index): NativeChatDiffLine => {
    if (
      metaIndices.has(index) ||
      line.startsWith('@@') ||
      line.startsWith('diff ') ||
      line.startsWith('index ')
    ) {
      return { kind: 'meta', text: line }
    }
    if (line.startsWith('+')) {
      added += 1
      return { kind: 'add', text: line.slice(1) }
    }
    if (line.startsWith('-')) {
      removed += 1
      return { kind: 'del', text: line.slice(1) }
    }
    return { kind: 'context', text: line }
  })
  // Structured diffs can contain one change; otherwise require two markers to avoid coloring ordinary dash-led prose.
  if (added + removed < (isStructuredDiff ? 1 : 2)) {
    return null
  }
  return bounded.truncated ? [...lines.slice(0, maxLines - 1), DIFF_TRUNCATED_LINE] : lines
}
