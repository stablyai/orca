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
// Lines that start a block of their own rather than going on with a paragraph.
export const UNLAZY = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|([-*_])(?:[ \t]*\1){2,}[ \t]*$|`{3,}|~{3,}|<)/

/** Whether a quoted line's text could be a paragraph a lazy line goes on with. A line with a pipe
 *  may be a table row, which none does, so it counts as no paragraph. */
function lazyFrom(rest: string): boolean {
  return (
    rest.trim() !== '' &&
    columns(leadingSpace(rest)) < 4 &&
    !rest.includes('|') &&
    !UNLAZY.test(rest)
  )
}
/** The lines of a quote or list item around the caret, with the characters that hold each one
 *  in it, and what starts the lines a break adds. A list item's text starts at `column`, which a
 *  tab in its indent may reach past; a quote's lines start where their markers end. */
export type Container = {
  first: Line
  lines: string[]
  cut: number[]
  prefix: string
  column?: number
}

type InnerLine = {
  text: string
  /** The whitespace the line starts with after the cut, as written. */
  space: string
  /** What writing that whitespace as spaces adds to its length. */
  grown: number
  /** Whether the spaces stand for that whitespace alone, with nothing of a tab the cut went through. */
  whole: boolean
}

/** A held line without what holds it. Its inner text starts at column `boundary`; a tab at its
 *  start, cut through or off a tab stop from there, would reach elsewhere from the inner line's
 *  start, so that indent is written as the spaces it was. */
function innerLine(held: string, cut: number, boundary?: number): InnerLine {
  const rest = held.slice(cut)
  const space = leadingSpace(rest)
  const start = boundary ?? columns(held.slice(0, cut))
  const over = columns(held.slice(0, cut)) - start
  if (over <= 0 && (start % 4 === 0 || !space.includes('\t'))) {
    return { text: rest, space, grown: 0, whole: true }
  }
  const width = columns(held.slice(0, cut) + space) - start
  return {
    text: ' '.repeat(width) + rest.slice(space.length),
    space,
    grown: width - space.length,
    whole: over <= 0
  }
}

function innerLines({ lines, cut, column }: Container): InnerLine[] {
  return lines.map((held, index) => innerLine(held, cut[index], index === 0 ? undefined : column))
}

/** A one-change edit of a container's inner text, as an edit of the whole text. */
export function outerEdit(container: Container, edit: ContainerEdit): ContainerEdit {
  const { first, lines, cut, prefix } = container
  const inner = innerLines(container)
  /** The line an offset in the inner text is on, that line's start in the whole text, and the
   *  offset within it. */
  const locate = (offset: number): { index: number; at: number; left: number } => {
    let at = first.start
    let left = offset
    let index = 0
    while (left > inner[index].text.length) {
      left -= inner[index].text.length + 1
      at += lines[index].length + 1
      index++
    }
    return { index, at, left }
  }
  /** An offset in the inner text, as one in the whole text. A line that a break replaces from its
   *  start in a list item goes with its indent, so it leaves no trailing spaces. */
  const outer = (offset: number, lineStart = false): number => {
    const { index, at, left } = locate(offset)
    const { space, grown } = inner[index]
    // Inside spaces written for a tab, the offset goes to the tab's start.
    const held = left >= space.length + grown ? left - grown : Math.min(left, space.length)
    const indentOnly = lines[index].slice(0, cut[index]).trim() === ''
    return lineStart && left === 0 && indentOnly ? at : at + cut[index] + held
  }
  // New lines stay inside the container; an indent copied from a line written with a tab gets the
  // tab back, as a code line's tab is code.
  const hold = (added: string, from: number): string => {
    const { text, space, grown, whole } = inner[locate(from).index]
    const kept =
      grown > 0 && whole
        ? added.replaceAll(`\n${text.slice(0, space.length + grown)}`, `\n${space}`)
        : added
    return kept.replaceAll('\n', `\n${prefix}`)
  }
  const changes = edit.changes.map((change) => ({
    from: outer(change.from, change.text.startsWith('\n')),
    to: outer(change.to),
    text: hold(change.text, change.from)
  }))
  // A block break is one change, with the caret inside the text it adds.
  const [change] = edit.changes
  const end =
    changes[0].from +
    hold(change.text.slice(0, edit.selection.end - change.from), change.from).length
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
  container: Container
): { text: string; caret: number } | null {
  const { first, cut } = container
  const line = lineAt(text, caret)
  const above = text.slice(first.start, line.start).split('\n').length - 1
  if (caret < line.start + cut[above]) {
    return null
  }
  const inner = innerLines(container)
  const lineStart = inner.slice(0, above).reduce((sum, held) => sum + held.text.length + 1, 0)
  const left = caret - line.start - cut[above]
  const { space, grown } = inner[above]
  return {
    text: inner.map((held) => held.text).join('\n'),
    caret: lineStart + (left >= space.length ? left + grown : left)
  }
}

/** The quote the caret's line is in, with one level of quote markers to take off. */
function quoteAround(text: string, caret: number): Container | null {
  const line = lineAt(text, caret)
  const marker = QUOTE_MARKER.exec(line.text)?.[0]
  if (!marker) {
    return null
  }
  // Unmarked lines between marked ones go on lazily with the quote, which holds them unmarked.
  let first = line
  for (let at = line; at.start > 0;) {
    at = lineAt(text, at.start - 1)
    const marker = QUOTE_MARKER.exec(at.text)?.[0]
    if (marker !== undefined) {
      // Unmarked lines below go on lazily only from paragraph text: not a table row, code or a
      // block of its own.
      const rest = at.text.slice(marker.length)
      if (first.start !== at.end + 1 && !lazyFrom(rest)) {
        break
      }
      first = at
      continue
    }
    // Only paragraph text goes on lazily; a rule, heading, fence, HTML or list item ends the quote.
    if (at.text.trim() === '' || UNLAZY.test(at.text) || parseListItem(at.text)) {
      break
    }
  }
  let last = line
  while (last.end < text.length && QUOTE_MARKER.test(lineAt(text, last.end + 1).text)) {
    last = lineAt(text, last.end + 1)
  }
  const lines = text.slice(first.start, last.end).split('\n')
  const markers = lines.map((quoted) => QUOTE_MARKER.exec(quoted)?.[0] ?? '')
  // A tab after a marker indents the text by the columns past the one it gives up, which the inner
  // text loses. Lost alike on every line, that changes nothing until the indent reaches code; the
  // quote gets no edit where it does, or where lines lose different amounts.
  const spares = new Set<number>()
  const tabbed = lines.some((quoted, index) => {
    const held = markers[index]
    const spare = columns(held) - held.length
    const rest = quoted.slice(held.length)
    if (rest.trim() === '' || held === '') {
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
  return { first, lines, cut, prefix: ' '.repeat(content), column: content }
}

/** The length of the start of `line` that reaches `column`. */
function columnLength(line: string, column: number): number {
  let length = 0
  while (length < line.length && columns(line.slice(0, length)) < column) {
    length++
  }
  return length
}
