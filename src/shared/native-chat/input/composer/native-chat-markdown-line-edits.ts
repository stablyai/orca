import { lineStructure, type MarkdownStructure } from './native-chat-markdown-structure'
import { indentListItem, listLineBreak } from './native-chat-markdown-list-items'
import {
  closesFence,
  columns,
  fencedLines,
  type FencedBlock,
  type Line,
  leadingSpace,
  lineAt,
  mapOffset,
  type MarkdownTextChange,
  parseListItem
} from './native-chat-markdown-lines'
import { tableLineBreak } from './native-chat-markdown-tables'
import {
  containerAround,
  containerPrefix,
  innerText,
  listItemAround,
  outerEdit,
  QUOTE_MARKER,
  UNLAZY
} from './native-chat-markdown-containers'

export type { MarkdownTextChange } from './native-chat-markdown-lines'
export type { MarkdownStructure } from './native-chat-markdown-structure'

/** Plain-text edits for the composer's line keys, so the text stays exactly what the agent gets. */
export type MarkdownTextEdit = {
  /** Sorted. */
  changes: MarkdownTextChange[]
  /** In the edited text. */
  selection: { start: number; end: number }
}

const INDENT = '  '

// Only spaces and tabs are blank; a no-break space is text.
const blank = (line: string): boolean => /^[ \t]*$/.test(line)

/** The fenced code block holding the line at `offset`, read from the top; null on its closing fence.
 *  A fence inside HTML is HTML text and opens none. */
function codeBlockAt(
  text: string,
  offset: number,
  structure: MarkdownStructure
): FencedBlock | null {
  const target = lineAt(text, offset).start
  const opens = (line: Line): boolean => !structure.inHtmlBlock(text, line.start)
  for (const { line, block, closes } of fencedLines(text, 0, opens)) {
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
  if (start === end && above && above.start > block.open.start && blank(above.text)) {
    if (blank(text.slice(line.start))) {
      const close = `\n${fenceIndent}${block.fence.marker}\n`
      return [{ from: above.start - 1, to: text.length, text: close }]
    }
  }
  // Before the opening fence's marker, the fence keeps its own indent on the next line; in the list
  // marker before it, a line break would split that marker, so the key does what it does by default.
  const opening = line.start === block.open.start
  const beforeMarker = opening && start < line.start + line.text.indexOf(block.fence.marker)
  if (beforeMarker && !blank(text.slice(line.start, start))) {
    return null
  }
  const own = opening ? '' : leadingSpace(text.slice(line.start, start))
  return [{ from: start, to: end, text: `\n${opening && !beforeMarker ? fenceIndent : own}` }]
}

function indentCode(
  text: string,
  start: number,
  end: number,
  block: FencedBlock,
  outdent: boolean,
  structure: MarkdownStructure
) {
  // A selection ending at a line's start leaves that line alone, as in a code editor.
  const stop = end > start && lineAt(text, end).start === end ? end - 1 : end
  const first = lineAt(text, start)
  const last = stop === start ? block : codeBlockAt(text, stop, structure)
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
    // Outdented, a fence line of code can become the block's closing fence.
    const outdented = line.text.slice(0, kept) + line.text.slice(kept + cut)
    if (cut > 0 && closesFence(outdented, block.fence, block.container)) {
      return null
    }
    if (cut > 0 || (!outdent && line.text !== '')) {
      const from = line.start + kept
      changes.push({ from, to: from + cut, text: outdent ? '' : INDENT })
    }
    if (line.end >= stop) {
      return changes
    }
  }
}

/** The quote markers a line starts with, each with the space or tab after it. Markdown counts
 *  columns: a tab after a marker gives that marker one column and indents what follows by the
 *  rest, and four columns of indent make the rest code, not another marker. */
function quotePrefix(line: string): string | null {
  let end = -1
  let at = 0
  let column = 0
  // The columns a tab after the last marker has left over.
  let extra = 0
  for (;;) {
    const space = leadingSpace(line.slice(at))
    const width = columns(space, column)
    if (extra + width > 3 || line[at + space.length] !== '>') {
      return end === -1 ? null : line.slice(0, end)
    }
    column += width + 1
    at += space.length + 1
    extra = 0
    if (line[at] === ' ' || line[at] === '\t') {
      const step = columns(line[at], column)
      extra = step - 1
      column += step
      at++
    }
    end = at
  }
}

/** Shift+Enter on code or a table, inside any quotes and list items; null anywhere else. */
function blockLineBreak(
  text: string,
  caret: number,
  structure: MarkdownStructure
): MarkdownTextEdit | null {
  const block = codeBlockAt(text, caret, structure)
  if (!block) {
    return nestedBlockBreak(text, caret, structure)
  }
  const changes = codeLineBreak(text, caret, caret, block)
  const end = changes && mapOffset(changes, caret)
  return changes && { changes, selection: { start: end!, end: end! } }
}

/** A table, inside the innermost quote or list item that holds it; code is found before this. */
function nestedBlockBreak(
  text: string,
  caret: number,
  structure: MarkdownStructure
): MarkdownTextEdit | null {
  const container = containerAround(text, caret, structure)
  if (!container) {
    return tableLineBreak(text, caret, structure)
  }
  const inside = innerText(text, caret, container)
  const edit = inside && blockLineBreak(inside.text, inside.caret, structure)
  return edit && outerEdit(container, edit)
}

/** Shift+Enter on a quote inside a list item: the quote goes on, or ends, inside the item. */
function listedQuoteBreak(
  text: string,
  caret: number,
  structure: MarkdownStructure
): MarkdownTextEdit | null {
  const item = listItemAround(text, caret, structure)
  const inside = item && innerText(text, caret, item)
  if (!inside || !QUOTE_MARKER.test(lineAt(inside.text, inside.caret).text)) {
    return null
  }
  const changes =
    listLineBreak(inside.text, inside.caret) ?? quoteLineBreak(inside.text, inside.caret)
  if (!changes) {
    return null
  }
  const end = mapOffset(changes, inside.caret)
  return outerEdit(item, { changes, selection: { start: end, end } })
}

/** Shift+Enter on a quoted line keeps the quote; on an empty quoted line it ends it. */
function quoteLineBreak(text: string, caret: number): MarkdownTextChange[] | null {
  const line = lineAt(text, caret)
  const prefix = quotePrefix(line.text)
  if (!prefix || caret < line.start + prefix.length) {
    return null
  }
  // Only spaces and tabs are blank; a no-break space is text.
  if (/^[ \t]*$/.test(line.text.slice(prefix.length))) {
    // Ended above a line, the quote would leave that line to whatever is above it instead.
    return line.end < text.length && !blank(lineAt(text, line.end + 1).text)
      ? null
      : [{ from: line.start, to: line.end, text: '' }]
  }
  return lazyBelow(text, caret, Infinity)
    ? null
    : [{ from: caret, to: caret, text: `\n${prefix.trimEnd()} ` }]
}

/** Whether a new empty item or quote line at `caret`, the end of its line, would come between the
 *  line and one that only goes on with its paragraph: a lazy line, indented less than `content`,
 *  which would leave the item or quote, or one four columns past it, which would turn into code. */
function lazyBelow(text: string, caret: number, content: number): boolean {
  const line = lineAt(text, caret)
  if (!blank(text.slice(caret, line.end)) || line.end >= text.length) {
    return false
  }
  const below = lineAt(text, line.end + 1).text
  const indent = columns(leadingSpace(below))
  if (blank(below) || indent >= content + 4) {
    return !blank(below)
  }
  // Four columns in, a marker is text too.
  const item = indent < 4 && parseListItem(below)
  return indent < content && !QUOTE_MARKER.test(below) && !UNLAZY.test(below) && !item
}

/** Shift+Enter on a list item, kept only when its new item is one: an empty item cannot break into
 *  a paragraph, and a lazy line below must not be left behind. */
function listBreak(
  text: string,
  caret: number,
  structure: MarkdownStructure
): MarkdownTextChange[] | null {
  const line = lineAt(text, caret).text
  const item = parseListItem(line)
  // An empty item has no paragraph for a line to go on with, but ended, it would leave the text
  // indented under it to whatever is above.
  const empty = item && blank(line.slice(item.contentStart))
  const end = lineAt(text, caret).end
  const below = end < text.length ? lineAt(text, end + 1).text : ''
  const held = empty && !blank(below) && columns(leadingSpace(below)) >= item.contentColumn
  const lazy = item && !empty && lazyBelow(text, caret, item.contentColumn)
  const changes = item && !lazy && !held && listLineBreak(text, caret)
  if (!changes) {
    return null
  }
  const next = applyMarkdownTextEdit(text, { changes, selection: { start: caret, end: caret } })
  // Both the item's line, split or ended, and the line the caret moves to stay items or blank.
  const starts = structure.listItemLineStarts(next)
  const kept = [lineAt(next, lineAt(text, caret).start), lineAt(next, mapOffset(changes, caret))]
  return kept.every((made) => blank(made.text) || starts.has(made.start)) ? changes : null
}

/** Tab or Shift+Tab on a list item, kept only when the item stays one: an empty item cannot break
 *  into the text of the item it would nest under, nor can one go into that item's open code. */
function movedItem(
  text: string,
  caret: number,
  outdent: boolean,
  structure: MarkdownStructure
): MarkdownTextChange[] | null {
  const changes = indentListItem(text, caret, outdent)?.sort((a, b) => a.from - b.from)
  if (!changes) {
    return null
  }
  const next = applyMarkdownTextEdit(text, { changes, selection: { start: caret, end: caret } })
  const moved = lineAt(next, mapOffset(changes, caret)).start
  // Nor may the move take code below into an item or let it out of one, or lose an item nested
  // under it, as a tab after the marker that widens with it can.
  const literal = structure.literalText
  const same = !literal || literal(next) === literal(text)
  const items = structure.listItemLineStarts(next)
  const kept = items.size === structure.listItemLineStarts(text).size
  return same && kept && items.has(moved) ? changes : null
}

/** Enter in a fenced code block adds a line instead of sending; Shift+Enter (a phone's Return) also
 *  continues a list, a quote or a table. Tab and Shift+Tab indent a code block's selected lines or
 *  nest the list item at the caret. Null leaves the key's default: send, a plain newline, or focus
 *  moving. `structure` reads the lists, HTML and code spans that decide what a line is. */
export function markdownKeyEdit(
  text: string,
  start: number,
  end: number,
  key: 'Enter' | 'Tab',
  shift: boolean,
  structure: MarkdownStructure
): MarkdownTextEdit | null {
  const block = codeBlockAt(text, start, structure)
  const lineStart = lineAt(text, start).start
  // Only a marker the parser reads opens an item: `2.` under a paragraph, a marker in indented
  // code, HTML or a code span is text.
  const listed = (): boolean => structure.listItemLineStarts(text).has(lineStart)
  let changes: MarkdownTextChange[] | null = null
  if (block) {
    changes =
      key === 'Tab'
        ? indentCode(text, start, end, block, shift, structure)
        : codeLineBreak(text, start, end, block)
  } else if (start === end && key === 'Tab') {
    changes = listed() ? movedItem(text, start, shift, structure) : null
  } else if (start === end && shift) {
    // Inside an HTML block, list and quote markers are HTML text.
    if (structure.inHtmlBlock(text, lineStart)) {
      return null
    }
    // A table places the caret in its new row, not after the inserted text.
    const inBlock = nestedBlockBreak(text, start, structure)
    if (inBlock) {
      return inBlock
    }
    const quoted = listedQuoteBreak(text, start, structure)
    if (quoted) {
      return quoted
    }
    changes = listed() ? listBreak(text, start, structure) : quoteLineBreak(text, start)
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
 *  report the text before or after it moves the caret, so both `caret` and `caret - 1` are tried.
 *  The phone reads the structure line by line, so a doubtful line keeps the plain newline. */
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
  const edit =
    at === undefined ? null : markdownKeyEdit(before, at, at, 'Enter', true, lineStructure)
  if (!edit) {
    return null
  }
  const text = applyMarkdownTextEdit(before, edit)
  return text === after ? null : { text, caret: edit.selection.end }
}
