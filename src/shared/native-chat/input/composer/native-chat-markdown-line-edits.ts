import { indentListItem, listLineBreak } from './native-chat-markdown-list-items'
import {
  columns,
  fencedLines,
  type FencedBlock,
  leadingSpace,
  type Line,
  lineAt,
  mapOffset,
  type MarkdownTextChange
} from './native-chat-markdown-lines'

export type { MarkdownTextChange } from './native-chat-markdown-lines'

/** Plain-text edits for the composer's line keys, so the text stays exactly what the agent gets. */
export type MarkdownTextEdit = {
  /** Sorted. */
  changes: MarkdownTextChange[]
  /** In the edited text. */
  selection: { start: number; end: number }
}

const INDENT = '  '

/** The fenced code block holding the line at `offset`, read from the top; null on its closing fence. */
function codeBlockAt(text: string, offset: number): FencedBlock | null {
  const target = lineAt(text, offset).start
  for (const { line, block, closes } of fencedLines(text)) {
    if (line.start === target) {
      return closes ? null : block
    }
  }
  return null
}

/** A new line that keeps the indent, or two blank lines ending an unclosed block close its fence. */
function codeLineBreak(text: string, start: number, end: number, block: FencedBlock) {
  const line = lineAt(text, start)
  const above = line.start > block.open.start ? lineAt(text, line.start - 1) : null
  // Code in a list item lines up under the fence, past the item's marker.
  const fenceIndent = ' '.repeat(block.fence.column)
  if (
    start === end &&
    above &&
    above.start > block.open.start &&
    above.text.trim() === '' &&
    text.slice(line.start).trim() === ''
  ) {
    const close = `\n${fenceIndent}${block.fence.marker}\n`
    return [{ from: above.start - 1, to: text.length, text: close }]
  }
  const indent =
    line.start === block.open.start ? fenceIndent : leadingSpace(text.slice(line.start, start))
  return [{ from: start, to: end, text: `\n${indent}` }]
}

/** The length of the leading whitespace that reaches `column`, or all of it when shorter. */
function containerPrefix(line: string, column: number): number {
  const space = leadingSpace(line)
  let length = 0
  while (length < space.length && columns(space.slice(0, length)) < column) {
    length++
  }
  return length
}

function selectionStop(text: string, start: number, end: number): number {
  // A selection ending at a line's start leaves that line alone, as in a code editor.
  return end > start && lineAt(text, end).start === end ? end - 1 : end
}

function indentLines(
  text: string,
  first: Line,
  stop: number,
  outdent: boolean,
  container = 0
): MarkdownTextChange[] {
  const changes: MarkdownTextChange[] = []
  for (let line = first; ; line = lineAt(text, line.end + 1)) {
    // Outdenting inside a code block keeps the list item's indent that holds the line in its block.
    const kept = outdent && container > 0 ? containerPrefix(line.text, container) : 0
    const cut = outdent ? (/^(?: {1,2}|\t)/.exec(line.text.slice(kept))?.[0].length ?? 0) : 0
    if (cut > 0 || (!outdent && line.text !== '')) {
      const from = line.start + kept
      changes.push({ from, to: from + cut, text: outdent ? '' : INDENT })
    }
    if (line.end >= stop) {
      return changes
    }
  }
}

function indentCode(
  text: string,
  start: number,
  end: number,
  block: FencedBlock,
  outdent: boolean
) {
  const stop = selectionStop(text, start, end)
  const first = lineAt(text, start)
  const last = stop === start ? block : codeBlockAt(text, stop)
  if (first.start === block.open.start || last?.open.start !== block.open.start) {
    return null
  }
  if (start === end && !outdent) {
    return [{ from: start, to: start, text: INDENT }]
  }
  return indentLines(text, first, stop, outdent, block.container)
}

function selectionTouchesCodeBlock(text: string, firstStart: number, lastStart: number): boolean {
  for (const { line, block } of fencedLines(text)) {
    if (line.start > lastStart) {
      return false
    }
    if (line.start >= firstStart && block !== null) {
      return true
    }
  }
  return false
}

function indentSelection(
  text: string,
  start: number,
  end: number,
  outdent: boolean
): MarkdownTextChange[] | null {
  const stop = selectionStop(text, start, end)
  const first = lineAt(text, start)
  const last = lineAt(text, stop)
  if (first.start === last.start || selectionTouchesCodeBlock(text, first.start, last.start)) {
    return null
  }
  return indentLines(text, first, stop, outdent)
}

export type MarkdownKey = 'Enter' | 'Tab' | 'ArrowDown' | 'ArrowRight'

/** Moves below a closing fence at the end of the draft, since its line sits inside the code frame. */
function exitTrailingCodeBlock(
  text: string,
  start: number,
  end: number,
  key: 'ArrowDown' | 'ArrowRight',
  shift: boolean
): MarkdownTextEdit | null {
  if (shift || start !== end) {
    return null
  }
  const line = lineAt(text, start)
  if (line.end !== text.length || (key === 'ArrowRight' && start !== line.end)) {
    return null
  }
  for (const entry of fencedLines(text)) {
    if (entry.line.start === line.start) {
      return entry.closes
        ? {
            changes: [{ from: text.length, to: text.length, text: '\n' }],
            selection: { start: text.length + 1, end: text.length + 1 }
          }
        : null
    }
  }
  return null
}

/** Enter in a fenced code block adds a line instead of sending; Shift+Enter (a phone's Return) also
 *  continues a list. Tab and Shift+Tab indent a code block's selected lines, indent or outdent
 *  multi-line selections outside code blocks, or nest the list item at the caret.
 *  ArrowDown/ArrowRight on a trailing closing fence steps below the block. Null leaves the key's
 *  default: send, a plain newline, cursor move, or focus moving. */
export function markdownKeyEdit(
  text: string,
  start: number,
  end: number,
  key: MarkdownKey,
  shift: boolean
): MarkdownTextEdit | null {
  if (key === 'ArrowDown' || key === 'ArrowRight') {
    return exitTrailingCodeBlock(text, start, end, key, shift)
  }
  const block = codeBlockAt(text, start)
  let changes: MarkdownTextChange[] | null = null
  if (block) {
    changes =
      key === 'Tab'
        ? indentCode(text, start, end, block, shift)
        : codeLineBreak(text, start, end, block)
  } else if (start === end && (key === 'Tab' || shift)) {
    changes = key === 'Tab' ? indentListItem(text, start, shift) : listLineBreak(text, start)
  } else if (key === 'Tab' && start !== end) {
    changes = indentSelection(text, start, end, shift)
  }
  if (!changes?.length) {
    return null
  }
  changes.sort((a, b) => a.from - b.from)
  return { changes, selection: { start: mapOffset(changes, start), end: mapOffset(changes, end) } }
}

/** Applies an edit's sorted changes to the text it was made for. */
export function applyMarkdownTextEdit(text: string, { changes }: MarkdownTextEdit): string {
  let result = ''
  let copied = 0
  for (const change of changes) {
    result += text.slice(copied, change.from) + change.text
    copied = change.to
  }
  return result + text.slice(copied)
}

/** A phone field's Return: the field already holds `after`, `before` plus one newline. Returns the
 *  text Shift+Enter would have made instead, or null when the plain newline stands. The field may
 *  report the text before or after it moves the caret, so both `caret` and `caret - 1` are tried. */
export function markdownReturnEdit(
  before: string,
  after: string,
  caret: number
): { text: string; caret: number } | null {
  if (after.length !== before.length + 1) {
    return null
  }
  const at = [caret, caret - 1].find(
    (offset) =>
      after[offset] === '\n' && after === `${before.slice(0, offset)}\n${before.slice(offset)}`
  )
  const edit = at === undefined ? null : markdownKeyEdit(before, at, at, 'Enter', true)
  if (!edit) {
    return null
  }
  const text = applyMarkdownTextEdit(before, edit)
  return text === after ? null : { text, caret: edit.selection.end }
}
