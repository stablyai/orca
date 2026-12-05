import { inHtmlBlock } from './native-chat-markdown-html'
import { indentListItem, listLineBreak } from './native-chat-markdown-list-items'
import {
  columns,
  fencedLines,
  type FencedBlock,
  leadingSpace,
  type Line,
  lineAt,
  mapOffset,
  type MarkdownTextChange,
  parseListItem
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

/** Shift+Enter on code or a table, inside any quotes and list items; null anywhere else. */
function blockLineBreak(text: string, caret: number): MarkdownTextEdit | null {
  const block = codeBlockAt(text, caret)
  if (!block) {
    return nestedBlockBreak(text, caret)
  }
  const changes = codeLineBreak(text, caret, caret, block)
  const end = mapOffset(changes, caret)
  return { changes, selection: { start: end, end } }
}

/** The lines of a quote or list item around the caret, with the characters that hold each one
 *  in it, and what starts the lines a break adds. */
type Container = { first: Line; lines: string[]; cut: number[]; prefix: string }

/** A table, inside the innermost quote or list item that holds it; code is found before this. */
function nestedBlockBreak(text: string, caret: number): MarkdownTextEdit | null {
  const container = containerAround(text, caret)
  if (!container) {
    return tableLineBreak(text, caret)
  }
  const { first, lines, cut, prefix } = container
  const inside = innerText(text, caret, container)
  const edit = inside && blockLineBreak(inside.text, inside.caret)
  if (!edit) {
    return null
  }
  /** An offset in the inner text, as one in the whole text. A line's start in a list item is the
   *  start of its indent, so a line the break replaces leaves no trailing spaces. */
  const outer = (offset: number): number => {
    let at = first.start
    let left = offset
    let index = 0
    while (left > lines[index].length - cut[index]) {
      left -= lines[index].length - cut[index] + 1
      at += lines[index].length + 1
      index++
    }
    const indentOnly = lines[index].slice(0, cut[index]).trim() === ''
    return left === 0 && indentOnly ? at : at + cut[index] + left
  }
  // New lines stay inside the container.
  const hold = (added: string): string => added.replaceAll('\n', `\n${prefix}`)
  const changes = edit.changes.map((change) => ({
    from: outer(change.from),
    to: outer(change.to),
    text: hold(change.text)
  }))
  // A block break is one change, with the caret inside the text it adds.
  const [change] = edit.changes
  const end = changes[0].from + hold(change.text.slice(0, edit.selection.end - change.from)).length
  return { changes, selection: { start: end, end } }
}

/** The outer of the quote and the list item around the caret; the inner one is found inside it. */
function containerAround(text: string, caret: number): Container | null {
  const quote = quoteAround(text, caret)
  const item = listItemAround(text, caret)
  return quote && item ? (item.first.start < quote.first.start ? item : quote) : (quote ?? item)
}

/** The container's text without what holds its lines, and the caret in it; null when the caret
 *  sits in that prefix. */
function innerText(
  text: string,
  caret: number,
  { first, lines, cut }: Container
): { text: string; caret: number } | null {
  const line = lineAt(text, caret)
  const above = text.slice(first.start, line.start).split('\n').length - 1
  if (caret < line.start + cut[above]) {
    return null
  }
  const innerLine = lines
    .slice(0, above)
    .reduce((sum, held, index) => sum + held.length - cut[index] + 1, 0)
  return {
    text: lines.map((held, index) => held.slice(cut[index])).join('\n'),
    caret: innerLine + caret - line.start - cut[above]
  }
}

/** Whether the caret's line is HTML text, in an HTML block at any quote or list depth. */
function inHtmlAt(text: string, caret: number): boolean {
  if (inHtmlBlock(text, lineAt(text, caret).start)) {
    return true
  }
  const container = containerAround(text, caret)
  const inside = container && innerText(text, caret, container)
  return inside ? inHtmlAt(inside.text, inside.caret) : false
}

/** The quote the caret's line is in, with one level of quote markers to take off. */
function quoteAround(text: string, caret: number): Container | null {
  const line = lineAt(text, caret)
  const marker = QUOTE_MARKER.exec(line.text)?.[0]
  if (!marker) {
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
  return { first, lines, cut, prefix: `${marker.trimEnd()} ` }
}

/** The innermost list item the caret's line is in: the nearest item above whose text starts at or
 *  before every line between, and the lines down to the first one indented less than its text. */
function listItemAround(text: string, caret: number): Container | null {
  const line = lineAt(text, caret)
  let item = parseListItem(line.text)
  let first = line
  let least = columns(leadingSpace(line.text))
  while (!item) {
    if (least === 0 || first.start === 0) {
      return null
    }
    first = lineAt(text, first.start - 1)
    if (first.text.trim() === '') {
      continue
    }
    const above = parseListItem(first.text)
    if (above && above.contentColumn <= least) {
      item = above
    } else {
      least = Math.min(least, above ? above.width : columns(leadingSpace(first.text)))
    }
  }
  const content = item.contentColumn
  let last = line
  while (last.end < text.length) {
    const next = lineAt(text, last.end + 1)
    if (next.text.trim() !== '' && columns(leadingSpace(next.text)) < content) {
      break
    }
    last = next
  }
  const lines = text.slice(first.start, last.end).split('\n')
  // The item's own line gives up its marker; the others the indent that reaches its text.
  const cut = lines.map((held, index) =>
    index === 0 ? columnLength(held, content) : containerPrefix(held, content)
  )
  return { first, lines, cut, prefix: ' '.repeat(content) }
}

/** The length of the start of `line` that reaches `column`. */
function columnLength(line: string, column: number): number {
  let length = 0
  while (length < line.length && columns(line.slice(0, length)) < column) {
    length++
  }
  return length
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
    // Inside an HTML block, list and quote markers are HTML text.
    if (inHtmlAt(text, start)) {
      return null
    }
    // A table places the caret in its new row, not after the inserted text.
    const inBlock = nestedBlockBreak(text, start)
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
