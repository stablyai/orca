import { indentListItem, listLineBreak } from './native-chat-markdown-list-items'
import {
  columns,
  fencedLines,
  type FencedBlock,
  leadingSpace,
  lineAt,
  mapOffset,
  type MarkdownTextChange
} from './native-chat-markdown-lines'
import { tableLineBreak } from './native-chat-markdown-tables'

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
  if (start === end && above && above.start > block.open.start && above.text.trim() === '') {
    if (text.slice(line.start).trim() === '') {
      const close = `\n${fenceIndent}${block.fence.marker}\n`
      return [{ from: above.start - 1, to: text.length, text: close }]
    }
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

function indentCode(
  text: string,
  start: number,
  end: number,
  block: FencedBlock,
  outdent: boolean
) {
  // A selection ending at a line's start leaves that line alone, as in a code editor.
  const stop = end > start && lineAt(text, end).start === end ? end - 1 : end
  const first = lineAt(text, start)
  const last = stop === start ? block : codeBlockAt(text, stop)
  if (first.start === block.open.start || last?.open.start !== block.open.start) {
    return null
  }
  if (start === end && !outdent) {
    return [{ from: start, to: start, text: INDENT }]
  }
  const changes: MarkdownTextChange[] = []
  for (let line = first; ; line = lineAt(text, line.end + 1)) {
    // Outdenting keeps the list item's indent that holds the line in its block.
    const kept = outdent ? containerPrefix(line.text, block.container) : 0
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

// Spaces only: a tab reaches the fourth column, which makes the line indented code. One space or
// tab belongs to each marker; what follows it indents the quote's content.
const QUOTE_PREFIX = /^ {0,3}>(?:[ \t]? {0,3}>)*[ \t]?/
const QUOTE_MARKER = /^ {0,3}>[ \t]?/

/** Shift+Enter on code or a table, at any quote depth; null anywhere else. */
function blockLineBreak(text: string, caret: number): MarkdownTextEdit | null {
  const block = codeBlockAt(text, caret)
  if (!block) {
    return quotedBlockBreak(text, caret) ?? tableLineBreak(text, caret)
  }
  const changes = codeLineBreak(text, caret, caret, block)
  const end = mapOffset(changes, caret)
  return { changes, selection: { start: end, end } }
}

/** Code or a table inside a quote, read with one level of quote markers taken off. */
function quotedBlockBreak(text: string, caret: number): MarkdownTextEdit | null {
  const line = lineAt(text, caret)
  const marker = QUOTE_MARKER.exec(line.text)?.[0]
  if (!marker || caret < line.start + marker.length) {
    return null
  }
  let first = line
  while (first.start > 0 && QUOTE_MARKER.test(lineAt(text, first.start - 1).text)) {
    first = lineAt(text, first.start - 1)
  }
  let last = line
  while (last.end < text.length && QUOTE_MARKER.test(lineAt(text, last.end + 1).text)) {
    last = lineAt(text, last.end + 1)
  }
  const lines = text.slice(first.start, last.end).split('\n')
  const cut = lines.map((quoted) => QUOTE_MARKER.exec(quoted)![0].length)
  const inner = lines.map((quoted, index) => quoted.slice(cut[index])).join('\n')
  const above = text.slice(first.start, line.start).split('\n').length - 1
  const innerLine = lines
    .slice(0, above)
    .reduce((sum, quoted, index) => sum + quoted.length - cut[index] + 1, 0)
  const edit = blockLineBreak(inner, innerLine + caret - line.start - marker.length)
  if (!edit) {
    return null
  }
  /** An offset in the inner text, as one in the whole text. */
  const outer = (offset: number): number => {
    let at = first.start
    let left = offset
    let index = 0
    while (left > lines[index].length - cut[index]) {
      left -= lines[index].length - cut[index] + 1
      at += lines[index].length + 1
      index++
    }
    return at + cut[index] + left
  }
  // New lines stay inside the quote.
  const quote = (added: string): string => added.replaceAll('\n', `\n${marker.trimEnd()} `)
  const changes = edit.changes.map((change) => ({
    from: outer(change.from),
    to: outer(change.to),
    text: quote(change.text)
  }))
  // A block break is one change, with the caret inside the text it adds.
  const [change] = edit.changes
  const end = changes[0].from + quote(change.text.slice(0, edit.selection.end - change.from)).length
  return { changes, selection: { start: end, end } }
}

/** Shift+Enter on a quoted line keeps the quote; on an empty quoted line it ends it. */
function quoteLineBreak(text: string, caret: number): MarkdownTextChange[] | null {
  const line = lineAt(text, caret)
  const prefix = QUOTE_PREFIX.exec(line.text)?.[0]
  if (!prefix || caret < line.start + prefix.length) {
    return null
  }
  if (line.text.slice(prefix.length).trim() === '') {
    return [{ from: line.start, to: line.end, text: '' }]
  }
  return [{ from: caret, to: caret, text: `\n${prefix.trimEnd()} ` }]
}

/** Enter in a fenced code block adds a line instead of sending; Shift+Enter (a phone's Return) also
 *  continues a list, a quote or a table. Tab and Shift+Tab indent a code block's selected lines or
 *  nest the list item at the caret. Null leaves the key's default: send, a plain newline, or focus
 *  moving. */
export function markdownKeyEdit(
  text: string,
  start: number,
  end: number,
  key: 'Enter' | 'Tab',
  shift: boolean
): MarkdownTextEdit | null {
  const block = codeBlockAt(text, start)
  let changes: MarkdownTextChange[] | null = null
  if (block) {
    changes =
      key === 'Tab'
        ? indentCode(text, start, end, block, shift)
        : codeLineBreak(text, start, end, block)
  } else if (start === end && key === 'Tab') {
    changes = indentListItem(text, start, shift)
  } else if (start === end && shift) {
    // A table places the caret in its new row, not after the inserted text.
    const inBlock = quotedBlockBreak(text, start) ?? tableLineBreak(text, start)
    if (inBlock) {
      return inBlock
    }
    changes = listLineBreak(text, start) ?? quoteLineBreak(text, start)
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
