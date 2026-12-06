import {
  columns,
  leadingSpace,
  type Line,
  lineAt,
  type ListItem,
  type MarkdownTextChange,
  parseListItem
} from './native-chat-markdown-lines'
import type { MarkdownStructure } from './native-chat-markdown-structure'

/** An edit as the composer's line keys make one: sorted changes, then the selection after them. */
export type ContainerEdit = {
  changes: MarkdownTextChange[]
  selection: { start: number; end: number }
}

/** The length of the leading whitespace that reaches `column`, or all of it when shorter. */
export function containerPrefix(line: string, column: number): number {
  const space = leadingSpace(line)
  let length = 0
  while (length < space.length && columns(space.slice(0, length)) < column) {
    length++
  }
  return length
}

export const QUOTE_MARKER = /^ {0,3}>[ \t]?/
/** The lines of a quote or list item around the caret, with the characters that hold each one
 *  in it, and what starts the lines a break adds. */
export type Container = { first: Line; lines: string[]; cut: number[]; prefix: string }

/** A held line without what holds it. A tab left at its start reaches the next tab stop from the
 *  column the cut ends at; where that column is off a stop, the tab would reach further from the
 *  line's start, so the indent is written as the spaces it was. `grown` is what that adds. */
function innerLine(held: string, cut: number): { text: string; space: number; grown: number } {
  const rest = held.slice(cut)
  const space = leadingSpace(rest).length
  const column = columns(held.slice(0, cut))
  if (column % 4 === 0 || !rest.slice(0, space).includes('\t')) {
    return { text: rest, space, grown: 0 }
  }
  const width = columns(rest.slice(0, space), column)
  return { text: ' '.repeat(width) + rest.slice(space), space, grown: width - space }
}

/** A one-change edit of a container's inner text, as an edit of the whole text. */
export function outerEdit(
  { first, lines, cut, prefix }: Container,
  edit: ContainerEdit
): ContainerEdit {
  const inner = lines.map((held, index) => innerLine(held, cut[index]))
  /** An offset in the inner text, as one in the whole text. A line that a break replaces from its
   *  start in a list item goes with its indent, so it leaves no trailing spaces. */
  const outer = (offset: number, lineStart = false): number => {
    let at = first.start
    let left = offset
    let index = 0
    while (left > inner[index].text.length) {
      left -= inner[index].text.length + 1
      at += lines[index].length + 1
      index++
    }
    const { space, grown } = inner[index]
    // Inside spaces written for a tab, the offset goes to the tab's start.
    const held = left >= space + grown ? left - grown : Math.min(left, space)
    const indentOnly = lines[index].slice(0, cut[index]).trim() === ''
    return lineStart && left === 0 && indentOnly ? at : at + cut[index] + held
  }
  // New lines stay inside the container.
  const hold = (added: string): string => added.replaceAll('\n', `\n${prefix}`)
  const changes = edit.changes.map((change) => ({
    from: outer(change.from, change.text.startsWith('\n')),
    to: outer(change.to),
    text: hold(change.text)
  }))
  // A block break is one change, with the caret inside the text it adds.
  const [change] = edit.changes
  const end = changes[0].from + hold(change.text.slice(0, edit.selection.end - change.from)).length
  return { changes, selection: { start: end, end } }
}

/** The outer of the quote and the list item around the caret; the inner one is found inside it. */
export function containerAround(
  text: string,
  caret: number,
  structure: MarkdownStructure
): Container | null {
  const quote = quoteAround(text, caret)
  const item = listItemAround(text, caret, structure)
  return quote && item ? (item.first.start < quote.first.start ? item : quote) : (quote ?? item)
}

/** The container's text without what holds its lines, and the caret in it; null when the caret
 *  sits in that prefix. */
export function innerText(
  text: string,
  caret: number,
  { first, lines, cut }: Container
): { text: string; caret: number } | null {
  const line = lineAt(text, caret)
  const above = text.slice(first.start, line.start).split('\n').length - 1
  if (caret < line.start + cut[above]) {
    return null
  }
  const inner = lines.map((held, index) => innerLine(held, cut[index]))
  const lineStart = inner.slice(0, above).reduce((sum, held) => sum + held.text.length + 1, 0)
  const left = caret - line.start - cut[above]
  const { space, grown } = inner[above]
  return {
    text: inner.map((held) => held.text).join('\n'),
    caret: lineStart + (left >= space ? left + grown : left)
  }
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
  if (lazyAbove(text, first)) {
    return null
  }
  let last = line
  while (last.end < text.length && QUOTE_MARKER.test(lineAt(text, last.end + 1).text)) {
    last = lineAt(text, last.end + 1)
  }
  const lines = text.slice(first.start, last.end).split('\n')
  const markers = lines.map((quoted) => QUOTE_MARKER.exec(quoted)![0])
  // A tab after a marker indents the text by the columns past the one it gives up, which the inner
  // text loses. Lost alike on every line, that changes nothing until the indent reaches code; the
  // quote gets no edit where it does, or where lines lose different amounts.
  const spares = new Set<number>()
  const tabbed = lines.some((quoted, index) => {
    const held = markers[index]
    const spare = columns(held) - held.length
    const rest = quoted.slice(held.length)
    if (rest.trim() === '') {
      return false
    }
    spares.add(spare)
    return spare > 0 && spare + columns(leadingSpace(rest), columns(held)) >= 4
  })
  if (tabbed || spares.size > 1) {
    return null
  }
  // New lines lose what the others lose, so a tab after the marker stays.
  const prefix = columns(marker) > marker.length ? marker : `${marker.trimEnd()} `
  return { first, lines, cut: markers.map((held) => held.length), prefix }
}

/** Whether unmarked lines above the quote's first marked line go on with a quote further up: a
 *  lazy line holds the quote together, so its marked lines alone are not its text. */
function lazyAbove(text: string, first: Line): boolean {
  for (let at = first; at.start > 0;) {
    at = lineAt(text, at.start - 1)
    if (at.text.trim() === '') {
      return false
    }
    if (QUOTE_MARKER.test(at.text)) {
      return true
    }
  }
  return false
}

/** The innermost list item the caret's line is in: the nearest item above whose text starts at or
 *  before every line between, and the lines down to the first one indented less than its text. */
export function listItemAround(
  text: string,
  caret: number,
  structure: MarkdownStructure
): Container | null {
  const line = lineAt(text, caret)
  // `2. x` under a paragraph is text, not an item.
  const real = structure.listItemLineStarts(text)
  const itemAt = (at: Line): ListItem | null => (real.has(at.start) ? parseListItem(at.text) : null)
  let item = itemAt(line)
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
    const above = itemAt(first)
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
  // A tab that reaches past the item's text keeps columns no inner text could hold.
  const overshoots = lines.some(
    (held, index) => index > 0 && columns(held.slice(0, cut[index])) > content
  )
  return overshoots ? null : { first, lines, cut, prefix: ' '.repeat(content) }
}

/** The length of the start of `line` that reaches `column`. */
function columnLength(line: string, column: number): number {
  let length = 0
  while (length < line.length && columns(line.slice(0, length)) < column) {
    length++
  }
  return length
}
