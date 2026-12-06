import { lineStructure, type MarkdownStructure } from './native-chat-markdown-structure'
import {
  indentListItem,
  itemLines,
  lineNumber,
  listLineBreak
} from './native-chat-markdown-list-items'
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
import { blank, lazyBelow, quoteLineBreak } from './native-chat-markdown-quote-lines'
import { tableLineBreak } from './native-chat-markdown-tables'
import {
  containerAround,
  containerPrefix,
  innerText,
  listItemAround,
  outerEdit,
  QUOTE_MARKER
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
// For applying changes whose selection does not matter.
const SELECTION = { start: 0, end: 0 }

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
  // Inside the marker, a line break would split the fence itself.
  const opening = line.start === block.open.start
  const marker = line.start + line.text.indexOf(block.fence.marker)
  const beforeMarker = opening && start < marker
  const listed = start <= marker && !blank(text.slice(line.start, start))
  if (opening && (listed || (start > marker && start < marker + block.fence.marker.length))) {
    return null
  }
  // The new line keeps the indent before the caret, so a fence split in its indent keeps its column.
  const own = leadingSpace(text.slice(line.start, start))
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

/** Shift+Enter on code or a table at any depth, kept where the parser agrees: on a code line, or
 *  where the line was a table row or the caret's new line is one. A table's lines that go on
 *  lazily with a quote's or an item's text are no table. */
function checkedBlockBreak(
  text: string,
  caret: number,
  structure: MarkdownStructure
): MarkdownTextEdit | null {
  const edit = nestedBlockBreak(text, caret, structure)
  const lines = structure.blockLines
  if (!edit || !lines) {
    return edit
  }
  const line = lineAt(text, caret).start
  if (lines(text, 'code').has(line) || lines(text, 'table').has(line)) {
    return edit
  }
  const next = applyMarkdownTextEdit(text, edit)
  return lines(next, 'table').has(lineAt(next, edit.selection.start).start) ? edit : null
}

/** Shift+Enter on a quote inside a list item: the quote goes on, or ends, inside the item. */
function listedQuoteBreak(
  text: string,
  caret: number,
  structure: MarkdownStructure
): MarkdownTextEdit | null {
  const item = listItemAround(text, caret, structure)
  const inside = item && innerText(text, caret, item)
  const own = inside && lineAt(inside.text, inside.caret)
  // The item's own lines leave out a lazy line below them, which the quote holds all the same.
  if (
    !own ||
    !QUOTE_MARKER.test(own.text) ||
    (own.end >= inside.text.length && lazyBelow(text, caret, Infinity))
  ) {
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

/** Shift+Enter on a list item, kept only when its new item is one: an empty item cannot break into
 *  a paragraph, and a lazy line below must not be left behind. */
function listBreak(
  text: string,
  caret: number,
  structure: MarkdownStructure
): MarkdownTextChange[] | null {
  const line = lineAt(text, caret).text
  // A marker alone is left as typed: the line break keeps it, as it would any text.
  const item = parseListItem(line)
  // An empty item has no paragraph for a line to go on with, but ended, it would leave the text
  // indented under it to whatever is above.
  const empty = item && blank(line.slice(item.contentStart))
  const end = lineAt(text, caret).end
  const below = end < text.length ? lineAt(text, end + 1).text : ''
  const held = empty && !blank(below) && columns(leadingSpace(below)) >= item.contentColumn
  const lazy = item && !empty && lazyBelow(text, caret, item.contentColumn)
  // Past a blank line, the item's own text would go to the new empty item, which cannot hold it.
  const rest = text.slice(end + 1).split('\n')
  const gap = end < text.length ? rest.findIndex((after) => !blank(after)) : -1
  const parted =
    item &&
    gap > 0 &&
    blank(text.slice(caret, end)) &&
    columns(leadingSpace(rest[gap])) >= item.contentColumn
  const changes = item && !lazy && !held && !parted && listLineBreak(text, caret)
  if (!changes) {
    return null
  }
  const next = applyMarkdownTextEdit(text, { changes, selection: { start: caret, end: caret } })
  // Both the item's line, split or ended, and the line the caret moves to stay items or blank.
  const starts = structure.listItemLineStarts(next)
  const kept = [lineAt(next, lineAt(text, caret).start), lineAt(next, mapOffset(changes, caret))]
  // Every other line stays what it was: `2024. Next` going on with the text is no item under it.
  const [own, fresh] = [lineNumber(text, caret), lineNumber(next, mapOffset(changes, caret))]
  const shift = next.split('\n').length - text.split('\n').length
  const was = itemLines(text, structure).map((at) => (at > own ? at + shift : at))
  const same = (lines: number[]) => lines.filter((at) => at !== own && at !== fresh).join()
  const lines = same(itemLines(next, structure)) === same(was)
  return lines && kept.every((made) => blank(made.text) || starts.has(made.start)) ? changes : null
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
  // The same lines open items before and after: a count could match with one lost and one gained.
  const kept = itemLines(next, structure).join() === itemLines(text, structure).join()
  return same && kept && structure.listItemLineStarts(next).has(moved) ? changes : null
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
    const inBlock = checkedBlockBreak(text, start, structure)
    if (inBlock) {
      return inBlock
    }
    const quoted = listedQuoteBreak(text, start, structure)
    changes = quoted
      ? quoted.changes
      : listed()
        ? listBreak(text, start, structure)
        : quoteLineBreak(text, start)
    changes?.sort((a, b) => a.from - b.from)
    // A new item or quote line must leave the code and HTML around it as they were: one put above
    // a lone tag, say, would end the container and let the tag take in a fence below.
    const literal = structure.literalText
    const next =
      changes && literal && applyMarkdownTextEdit(text, { changes, selection: SELECTION })
    if (next && literal(next) !== literal(text)) {
      return null
    }
    if (quoted) {
      return quoted
    }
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
