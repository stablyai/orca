import { countLinesLikeSplit } from '../../source-control/diff/large-diff-render-limit'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import { isRecord } from '../../agent-status/child-work/agent-status-child-work-value-guards'

export type NativeChatDiffLineKind = 'add' | 'del' | 'context' | 'meta'

export type NativeChatDiffLine = {
  kind: NativeChatDiffLineKind
  text: string
}

/** Tools whose call carries the edit itself, so its row is a file change. */
export const EDIT_TOOL_NAMES = new Set([
  'Edit',
  'MultiEdit',
  'Write',
  'str_replace',
  'apply_patch',
  // agy's edit tools, so their edits open the diff card instead of printing their arguments.
  'write_to_file',
  'write_file',
  'replace_file_content',
  'multi_replace_file_content',
  'edit_file'
])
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

/** Locates the file headers, rules and no-newline notes that are structure rather than content. */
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
    // Git's `\ No newline at end of file` note; requiring the space keeps prose like `\Users\me` as text.
    if (inHunk && line.startsWith('\\ ')) {
      metaIndices.add(index)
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

type BoundedLines = {
  lines: string[]
  truncated: boolean
  /** Characters kept from the value, charged against the caller's budget. */
  chars: number
}

function toLines(value: unknown, maxLines: number, maxChars = MAX_DIFF_CHARS): BoundedLines {
  if (typeof value !== 'string') {
    return { lines: [], truncated: false, chars: 0 }
  }
  const clipped = sliceAtCodeUnitLimit(value, maxChars)
  const lines = clipped === '' ? [] : clipped.split('\n', maxLines + 1)
  const truncated = value.length > maxChars || lines.length > maxLines
  const bounded = lines.slice(0, maxLines)
  if (!truncated && bounded.at(-1) === '') {
    bounded.pop()
  }
  return { lines: bounded, truncated, chars: clipped.length }
}

type PatchText = {
  text: string
  /** Line indices of the ---/+++ headers written for each change, known to be headers rather than content. */
  headerLineIndices: ReadonlySet<number>
  rawLineIndices: ReadonlySet<number>
}

const NO_LINE_INDICES: ReadonlySet<number> = new Set()

function patchTextFromToolInput(
  value: Record<string, unknown>,
  maxLines: number
): PatchText | null {
  if (typeof value.patch === 'string') {
    return {
      text: value.patch,
      headerLineIndices: NO_LINE_INDICES,
      rawLineIndices: NO_LINE_INDICES
    }
  }
  if (typeof value.diff === 'string') {
    return { text: value.diff, headerLineIndices: NO_LINE_INDICES, rawLineIndices: NO_LINE_INDICES }
  }
  if (!Array.isArray(value.changes)) {
    return null
  }
  const sections: string[] = []
  const headerLineIndices = new Set<number>()
  const rawLineIndices = new Set<number>()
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
    const isRawBody = kind?.type === 'add' || kind?.type === 'delete'
    const overCharLimit = length > MAX_DIFF_CHARS
    if (showsHeader && (!overCharLimit || isRawBody)) {
      const bodyStartLine = sectionStartLine + 2
      const visibleBody = overCharLimit
        ? sliceAtCodeUnitLimit(change.diff, MAX_DIFF_CHARS - (length - change.diff.length))
        : change.diff
      sectionStartLine = bodyStartLine + countLinesLikeSplit(visibleBody)
      if (isRawBody) {
        const end = Math.min(sectionStartLine, maxLines)
        for (let index = bodyStartLine; index < end; index += 1) {
          rawLineIndices.add(index)
        }
      }
    }
    // Keep the extra character that tells toLines the diff was truncated.
    if (overCharLimit) {
      break
    }
  }
  return sections.length > 0
    ? { text: sections.join('\n'), headerLineIndices, rawLineIndices }
    : null
}

export function diffFromToolCall(
  name: string,
  input: unknown,
  maxLines = DEFAULT_MAX_DIFF_LINES
): NativeChatDiffLine[] | null {
  if (!EDIT_TOOL_NAMES.has(name) || !isRecord(input)) {
    return null
  }
  const patchText = patchTextFromToolInput(input, maxLines)
  if (patchText !== null) {
    return diffFromText(
      patchText.text,
      maxLines,
      patchText.headerLineIndices,
      patchText.rawLineIndices
    )
  }
  const changed: NativeChatDiffLine[] = []
  let truncated = false
  // One budget per side across every entry, so a multi-edit card stays as small as one edit.
  let remainingOld = MAX_DIFF_CHARS
  let remainingNew = MAX_DIFF_CHARS
  const edits: unknown[] = Array.isArray(input.edits) ? input.edits : [input]
  for (const edit of edits) {
    if (truncated || changed.length > maxLines) {
      break
    }
    if (!isRecord(edit)) {
      continue
    }
    const oldLines = toLines(edit.old_string ?? edit.oldString ?? edit.old, maxLines, remainingOld)
    const newLines = toLines(
      edit.new_string ?? edit.newString ?? edit.new ?? edit.content ?? edit.file_text,
      maxLines,
      remainingNew
    )
    remainingOld -= oldLines.chars
    remainingNew -= newLines.chars
    truncated = oldLines.truncated || newLines.truncated
    for (const text of oldLines.lines) {
      changed.push({ kind: 'del', text })
    }
    for (const text of newLines.lines) {
      changed.push({ kind: 'add', text })
    }
  }
  if (changed.length === 0) {
    return null
  }
  const path = input.file_path ?? input.path
  const prefix: NativeChatDiffLine[] =
    typeof path === 'string' ? [{ kind: 'meta', text: path }] : []
  const combined = [...prefix, ...changed]
  return truncated || combined.length > maxLines
    ? [...combined.slice(0, maxLines - 1), DIFF_TRUNCATED_LINE]
    : combined
}

export function diffFromText(
  text: string,
  maxLines = DEFAULT_MAX_DIFF_LINES,
  headerLineIndices: ReadonlySet<number> = NO_LINE_INDICES,
  rawLineIndices: ReadonlySet<number> = NO_LINE_INDICES
): NativeChatDiffLine[] | null {
  if (text.length === 0) {
    return null
  }
  const bounded = toLines(text, maxLines)
  const { metaIndices, isStructuredDiff } = scanDiffStructure(bounded.lines, headerLineIndices)
  let added = 0
  let removed = 0
  const lines = bounded.lines.map((line, index): NativeChatDiffLine => {
    const row = classifyDiffLine(line, metaIndices.has(index))
    added += row.kind === 'add' ? 1 : 0
    removed += row.kind === 'del' ? 1 : 0
    // Why: whole-file add/delete bodies are raw content, so `- Build` stays a bullet; availability is unchanged.
    return rawLineIndices.has(index) ? { kind: 'context', text: line } : row
  })
  // Structured diffs can contain one change; otherwise require two markers to avoid coloring ordinary dash-led prose.
  if (added + removed < (isStructuredDiff ? 1 : 2)) {
    return null
  }
  return bounded.truncated ? [...lines.slice(0, maxLines - 1), DIFF_TRUNCATED_LINE] : lines
}

function classifyDiffLine(line: string, isMeta: boolean): NativeChatDiffLine {
  if (isMeta || line.startsWith('@@') || line.startsWith('diff ') || line.startsWith('index ')) {
    return { kind: 'meta', text: line }
  }
  if (line.startsWith('+')) {
    return { kind: 'add', text: line.slice(1) }
  }
  if (line.startsWith('-')) {
    return { kind: 'del', text: line.slice(1) }
  }
  return { kind: 'context', text: line }
}
