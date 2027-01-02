import { countLinesLikeSplit } from '../../source-control/diff/large-diff-render-limit'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import { isPlainRecord } from '../../validation/plain-record'
import type { NativeChatToolCallBlock } from '../native-chat-types'

type NativeChatDiffLineKind = 'add' | 'del' | 'context' | 'meta'

export type NativeChatDiffLine = {
  kind: NativeChatDiffLineKind
  text: string
}

/** Tools whose call carries the edit itself, so its row is a file change. */
export const EDIT_TOOL_NAMES = new Set([
  'Edit',
  'edit',
  'MultiEdit',
  'Write',
  'write',
  'str_replace',
  'apply_patch',
  // agy's edit tools, so their edits open the diff card instead of printing their arguments.
  'write_to_file',
  'write_file',
  'replace_file_content',
  'multi_replace_file_content',
  'edit_file'
])

/** OMP also calls its database and archive writes `write`, with the target under `path`. */
const FILE_PATH_EDIT_TOOL_NAMES = new Set(['edit', 'write'])

/** Whether a call's input holds a file change `diffFromToolCall` can show. */
export function carriesFileEdit(name: string, input: unknown): boolean {
  return (
    EDIT_TOOL_NAMES.has(name) &&
    (!FILE_PATH_EDIT_TOOL_NAMES.has(name) ||
      (isPlainRecord(input) && typeof input.filePath === 'string'))
  )
}

const MAX_DIFF_CHARS = 32_000
const DEFAULT_MAX_DIFF_LINES = 120
const DIFF_TRUNCATED_LINE: NativeChatDiffLine = {
  kind: 'meta',
  text: '… diff truncated …'
}

const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/
const BEGIN_PATCH = /^\*\*\* Begin Patch\r?$/
const PATCH_FILE_HEADER = /^\*\*\* (?:Add|Update|Delete) File: \s*\S/
/** Exclude ---/+++ from section markers: inside hunks they can be removed/added content (e.g. -- comment). Use isFileHeaderPair outside hunks. */
export const FILE_SECTION_START =
  /^(?:diff |index |old mode |new mode |new file mode |deleted file mode |similarity index |dissimilarity index |rename |copy |Binary files )/
// Markdown thematic break or YAML document separator, not a marker.
const BARE_RULE = /^(?:-{3,}|\+{3,})$/

type DiffStructure = {
  /** Lines that are structure rather than content, so they never count as add/del. */
  metaIndices: Set<number>
  /** Lines inside a unified hunk, where a leading space is the context sign. */
  hunkIndices: Set<number>
  /** The text has a unified diff header or a patch opener and file header. */
  isStructuredDiff: boolean
  isPatchEnvelope: boolean
}

/** Recognize adjacent --- old / +++ new headers only outside hunks; a single --- prefix can be removed -- comment or --i content. */
export function isFileHeaderPair(lines: readonly string[], index: number): boolean {
  return (lines[index] ?? '').startsWith('--- ') && (lines[index + 1] ?? '').startsWith('+++ ')
}

/** A whole file's added or deleted contents, or patch text with its own markers. */
type SectionBody = 'add' | 'del' | 'patch'

/** Locates the file headers, rules and no-newline notes that are structure rather than content. */
function scanDiffStructure(
  lines: string[],
  headerLineIndices: ReadonlyMap<number, SectionBody>
): DiffStructure {
  const metaIndices = new Set<number>()
  const hunkIndices = new Set<number>()
  const isPatchEnvelope = BEGIN_PATCH.test(lines[0] ?? '') && PATCH_FILE_HEADER.test(lines[1] ?? '')
  let isStructuredDiff = isPatchEnvelope
  let inHunk = false
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (headerLineIndices.has(index)) {
      metaIndices.add(index)
      inHunk = false
      continue
    }
    // Content lines in a patch envelope always start with a space, + or -.
    if (isPatchEnvelope) {
      if (line.startsWith('*** ')) {
        metaIndices.add(index)
      }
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
    if (inHunk) {
      hunkIndices.add(index)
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
  return { metaIndices, hunkIndices, isStructuredDiff, isPatchEnvelope }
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
  // Why: a trailing newline ends the last line; split's extra empty piece only exceeds the cap on the boundary.
  const lineText = clipped.endsWith('\n') ? clipped.slice(0, -1) : clipped
  const lines = clipped === '' ? [] : lineText.split('\n', maxLines + 1)
  const truncated = value.length > maxChars || lines.length > maxLines
  const bounded = lines.slice(0, maxLines)
  return { lines: bounded, truncated, chars: clipped.length }
}

type PatchText = {
  text: string
  /** Line indices of the ---/+++ headers written for each change, known to be headers rather than content. */
  headerLineIndices: ReadonlyMap<number, SectionBody>
}

const NO_HEADER_LINES: ReadonlyMap<number, SectionBody> = new Map()

// A filename can contain a line break. Each generated header must still occupy one line.
function headerPath(path: string): string {
  const clipped = sliceAtCodeUnitLimit(path, MAX_DIFF_CHARS + 1)
  return /[\r\n]/.test(clipped) ? JSON.stringify(clipped) : clipped
}

function patchTextFromToolInput(
  value: Record<string, unknown>,
  maxLines: number
): PatchText | null {
  if (typeof value.patch === 'string') {
    return { text: value.patch, headerLineIndices: NO_HEADER_LINES }
  }
  if (typeof value.patchText === 'string') {
    return { text: value.patchText, headerLineIndices: NO_HEADER_LINES }
  }
  if (typeof value.diff === 'string') {
    return { text: value.diff, headerLineIndices: NO_HEADER_LINES }
  }
  if (!Array.isArray(value.changes)) {
    return null
  }
  let text = ''
  let separator = ''
  const headerLineIndices = new Map<number, SectionBody>()
  let sectionStartLine = 0
  for (const entry of value.changes) {
    if (typeof entry !== 'object' || entry === null) {
      continue
    }
    const change = entry as Record<string, unknown>
    if (typeof change.diff !== 'string') {
      continue
    }
    const path = typeof change.path === 'string' ? headerPath(change.path) : 'file'
    const kind =
      typeof change.kind === 'object' && change.kind !== null
        ? (change.kind as Record<string, unknown>)
        : null
    const nextPath = kind && typeof kind.move_path === 'string' ? headerPath(kind.move_path) : path
    const header = `--- ${path}\n+++ ${nextPath}\n`
    const remaining = MAX_DIFF_CHARS + 1 - text.length - header.length
    const section = header + change.diff.slice(0, Math.max(0, remaining))
    // Headers past the line cap are never shown, so their lines need no counting.
    const showsHeader = sectionStartLine < maxLines
    const type = kind?.type ?? change.kind
    let body: SectionBody = 'patch'
    if (change.diff.length > 0 && (type === 'add' || type === 'delete')) {
      body = type === 'add' ? 'add' : 'del'
    }
    if (showsHeader) {
      headerLineIndices.set(sectionStartLine, body).set(sectionStartLine + 1, body)
    }
    text += separator + section
    // Keep the extra character that tells toLines the diff was truncated.
    if (text.length > MAX_DIFF_CHARS) {
      break
    }
    // A whole file's own trailing newline already ends its last line.
    separator = body !== 'patch' && change.diff.endsWith('\n') ? '' : '\n'
    if (showsHeader) {
      sectionStartLine += 1 + separator.length + countLinesLikeSplit(change.diff)
    }
  }
  return text.length > 0 ? { text, headerLineIndices } : null
}

export function diffFromToolCall(
  name: string,
  input: unknown,
  maxLines = DEFAULT_MAX_DIFF_LINES
): NativeChatDiffLine[] | null {
  if (!carriesFileEdit(name, input)) {
    return null
  }
  // Why: Copilot sends apply_patch as the bare patch string, not an object holding it.
  if (typeof input === 'string' && name === 'apply_patch') {
    const [opener = '', header = ''] = input.split('\n', 2)
    return BEGIN_PATCH.test(opener) && PATCH_FILE_HEADER.test(header)
      ? diffFromText(input, maxLines)
      : null
  }
  if (!isPlainRecord(input)) {
    return null
  }
  const patchText = patchTextFromToolInput(input, maxLines)
  if (patchText !== null) {
    return diffFromText(patchText.text, maxLines, patchText.headerLineIndices)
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
    if (!isPlainRecord(edit)) {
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
  const path = input.file_path ?? input.filePath ?? input.path
  const prefix: NativeChatDiffLine[] =
    typeof path === 'string' ? [{ kind: 'meta', text: path }] : []
  const combined = [...prefix, ...changed]
  return truncated || combined.length > maxLines
    ? [...combined.slice(0, maxLines - 1), DIFF_TRUNCATED_LINE]
    : combined
}

/** The diff a call's row opens to; none once a Diff row shows the finished edit. */
export function diffForToolCallRow(
  call: NativeChatToolCallBlock,
  hasDiffRow: boolean
): NativeChatDiffLine[] | null {
  return hasDiffRow && call.state === 'completed' && FILE_PATH_EDIT_TOOL_NAMES.has(call.name)
    ? null
    : diffFromToolCall(call.name, call.input)
}

export function diffFromText(
  text: string,
  maxLines = DEFAULT_MAX_DIFF_LINES,
  headerLineIndices: ReadonlyMap<number, SectionBody> = NO_HEADER_LINES
): NativeChatDiffLine[] | null {
  if (text.length === 0) {
    return null
  }
  const bounded = toLines(text, maxLines)
  const { metaIndices, hunkIndices, isStructuredDiff, isPatchEnvelope } = scanDiffStructure(
    bounded.lines,
    headerLineIndices
  )
  let markers = 0
  let body: SectionBody = 'patch'
  let hasWholeFileContent = false
  const lines = bounded.lines.map((line, index): NativeChatDiffLine => {
    const section = headerLineIndices.get(index)
    if (section) {
      body = section
      return { kind: 'meta', text: line }
    }
    if (body !== 'patch') {
      hasWholeFileContent = true
      return { kind: body, text: line }
    }
    const meta = metaIndices.has(index)
    if (!meta && (line.startsWith('+') || line.startsWith('-'))) {
      markers += 1
    }
    if (meta || line.startsWith('@@') || line.startsWith('diff ') || line.startsWith('index ')) {
      return { kind: 'meta', text: line }
    }
    if (line.startsWith('+')) {
      return { kind: 'add', text: line.slice(1) }
    }
    if (line.startsWith('-')) {
      return { kind: 'del', text: line.slice(1) }
    }
    return {
      kind: 'context',
      text:
        (isPatchEnvelope || hunkIndices.has(index)) && line.startsWith(' ') ? line.slice(1) : line
    }
  })
  // Structured diffs can contain one change; otherwise require two markers to avoid coloring ordinary dash-led prose.
  if (!hasWholeFileContent && markers < (isStructuredDiff ? 1 : 2)) {
    return null
  }
  return bounded.truncated ? [...lines.slice(0, maxLines - 1), DIFF_TRUNCATED_LINE] : lines
}
