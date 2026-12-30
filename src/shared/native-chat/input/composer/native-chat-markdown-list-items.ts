import type { MarkdownStructure } from './native-chat-markdown-structure'
import {
  columns,
  fencedLines,
  fencedLineStarts,
  leadingSpace,
  lineAt,
  parseListItem,
  reindent,
  type Line,
  type ListItem,
  type MarkdownTextChange
} from './native-chat-markdown-lines'

function nextMarker(item: ListItem): string {
  const { ordered } = item
  const marker = ordered
    ? `${String(ordered.number + 1).padStart(ordered.digits, '0')}${ordered.delimiter}`
    : item.bullet
  return `${item.indent}${marker} ${item.task ? '[ ] ' : ''}`
}

/** The list items above a line, nearest first. Blank lines and indented continuation text belong
 *  to the list; an unindented line that is not an item ends it. */
function* itemsAbove(text: string, line: Line): Generator<ListItem> {
  const code = fencedLineStarts(text.slice(0, line.start))
  for (let start = line.start; start > 0;) {
    const above = lineAt(text, start - 1)
    start = above.start
    // A number inside a code sample is text, not an item.
    const item = code.has(above.start) ? null : parseListItem(above.text)
    if (item) {
      yield item
    } else if (above.text.trim() !== '' && !/^[ \t]/.test(above.text) && !code.has(above.start)) {
      return
    }
  }
}

function parentItem(text: string, line: Line, width: number): ListItem | null {
  if (width === 0) {
    return null
  }
  for (const above of itemsAbove(text, line)) {
    if (above.width < width) {
      return above
    }
  }
  return null
}

/** The lines after `line` under a marker at `width` columns, down to the first non-blank line at or
 *  left of `width`. Blank lines are skipped; fenced code bodies count as deeper than anything, so an
 *  item whose text opens a fence owns the code below it while the item lasts. */
function* linesUnder(text: string, line: Line, width: number): Generator<[Line, number]> {
  for (const { line: below, block } of fencedLines(text, line.start)) {
    if (below.start === line.start) {
      continue
    }
    if (block && block.open.start !== below.start) {
      yield [below, Infinity]
      continue
    }
    if (below.text.trim() === '') {
      continue
    }
    const indent = columns(leadingSpace(below.text))
    if (indent <= width) {
      return
    }
    yield [below, indent]
  }
}

/** Renumbers the ordered items after `line` in `item`'s list, from `next`, until the list ends. */
function renumberFollowing(
  text: string,
  line: Line,
  item: ListItem | null,
  next = (item?.ordered?.number ?? 0) + 2,
  indentDelta = 0
): MarkdownTextChange[] {
  const delimiter = item?.ordered?.delimiter
  if (!item || !delimiter) {
    return []
  }
  const changes: MarkdownTextChange[] = []
  for (const [below, indent] of linesUnder(text, line, item.width - 1)) {
    if (indent > item.width) {
      continue
    }
    const sibling = parseListItem(below.text)
    if (sibling?.ordered?.delimiter !== delimiter) {
      break
    }
    // Only a number written with a leading zero keeps its width; 10 moving to 9 is not 09.
    const leadingZero = text[below.start + sibling.indent.length] === '0'
    const number = String(next++).padStart(leadingZero ? sibling.ordered.digits : 0, '0')
    // A tenth digit would make the marker text; the parser counts a list from its first number
    // anyway, so the rest keep theirs.
    if (number.length > 9) {
      break
    }
    const shifted = indentDelta === 0 ? sibling.indent : shiftIndent(below, indentDelta).text
    const { change, contentColumn } = rewriteMarker(below, sibling, shifted, number)
    if (change.text !== text.slice(change.from, change.to)) {
      changes.push(change)
    }
    // 9 to 10 moves the item's text a column, and what is nested under it with it.
    changes.push(...shiftChildren(text, below, sibling, contentColumn - sibling.contentColumn))
  }
  return changes
}

/** Shifts the lines nested under `item` by `delta` columns, so they move with it. Only the indent
 *  that reaches the item's text moves; past it a line's whitespace, such as a code tab, is its own. */
function shiftChildren(
  text: string,
  line: Line,
  item: ListItem,
  delta: number
): MarkdownTextChange[] {
  if (delta === 0) {
    return []
  }
  // Only lines that reach the item's text are its own: a fence left of it is not, nor its code.
  // An empty line in nested code has no indent to move.
  const moved = [...linesUnder(text, line, item.contentColumn - 1)].filter(
    ([below]) => below.text !== ''
  )
  return moved.map(([below, indent]) => {
    const boundary = Math.min(indent, item.contentColumn)
    // Spaces up to there, so a tab can't swallow or hide part of the step.
    const { cut, indent: text } = reindent(below.text, boundary, Math.max(boundary + delta, 0))
    return { from: below.start, to: below.start + cut, text }
  })
}

type Rewrite = { change: MarkdownTextChange; contentColumn: number }

/** Replaces `item`'s indent and number (an empty number keeps its own marker), and gives the column
 *  its text then starts at. */
function rewriteMarker(line: Line, item: ListItem, indent: string, number: string): Rewrite {
  const replaced = line.text.slice(
    0,
    item.indent.length + (number ? (item.ordered?.digits ?? 0) : 0)
  )
  const head = indent + number
  const rewritten = parseListItem(head + line.text.slice(replaced.length))
  return {
    change: { from: line.start, to: line.start + replaced.length, text: head },
    // Outdented into a rule (`\t- - -` to `- - -`) it is no item, but its text still moves.
    contentColumn:
      rewritten?.contentColumn ?? item.contentColumn + columns(head) - columns(replaced)
  }
}

function shiftIndent(line: Line, delta: number): MarkdownTextChange {
  const space = leadingSpace(line.text)
  // Spaces from here on, so a tab can't swallow or hide part of the step.
  const kept = Math.max(columns(space) + delta, 0)
  return { from: line.start, to: line.start + space.length, text: ' '.repeat(kept) }
}

/** Shift+Enter on a list item: the next item's marker, or an empty item ends its list. */
export function listLineBreak(text: string, caret: number): MarkdownTextChange[] | null {
  const line = lineAt(text, caret)
  const item = parseListItem(line.text)
  // A caret in or before the marker splits the line plainly.
  if (!item || caret < line.start + item.contentStart) {
    return null
  }
  // Only spaces and tabs are blank; a no-break space is text.
  if (!/^[ \t]*$/.test(line.text.slice(item.contentStart))) {
    // A tenth digit would make the next marker text.
    if (item.ordered && String(item.ordered.number + 1).length > 9) {
      return null
    }
    return [
      { from: caret, to: caret, text: `\n${nextMarker(item)}` },
      ...renumberFollowing(text, line, item)
    ]
  }
  // An empty item becomes the parent list's next item, or a plain empty line.
  const parent = parentItem(text, line, item.width)
  return [
    { from: line.start, to: line.end, text: parent ? nextMarker(parent) : '' },
    ...renumberFollowing(text, line, parent)
  ]
}

type Move = { rewrite: Rewrite; renumbered: MarkdownTextChange[] }

/** Tab nests the item holding the caret under the one above; Shift+Tab moves it out a level. */
export function indentListItem(
  text: string,
  caret: number,
  outdent: boolean
): MarkdownTextChange[] | null {
  const line = lineAt(text, caret)
  const item = parseListItem(line.text)
  const move = item && (outdent ? outdentItem(text, line, item) : indentItem(text, line, item))
  if (!item || !move) {
    return null
  }
  const { change, contentColumn } = move.rewrite
  return [
    change,
    // Nested lines follow the item's text, which a wider or narrower number also moves.
    ...shiftChildren(text, line, item, contentColumn - item.contentColumn),
    ...move.renumbered
  ]
}

function indentItem(text: string, line: Line, item: ListItem): Move | null {
  let child: ListItem | undefined
  for (const above of itemsAbove(text, line)) {
    if (above.width < item.width) {
      break
    }
    if (above.width > item.width) {
      child = child && child.width <= above.width ? child : above
      continue
    }
    // Nests under the sibling above, joining its sub-list when it has one.
    const continues = child?.ordered && child.ordered.delimiter === item.ordered?.delimiter
    return {
      rewrite: rewriteMarker(
        line,
        item,
        child?.indent ?? above.indent + ' '.repeat(above.contentColumn - above.width),
        item.ordered ? String(continues ? child!.ordered!.number + 1 : 1) : ''
      ),
      renumbered: renumberFollowing(text, line, item, item.ordered?.number)
    }
  }
  // The first item has nothing to nest under.
  return null
}

function outdentItem(text: string, line: Line, item: ListItem): Move | null {
  if (item.indent === '') {
    return null
  }
  const parent = parentItem(text, line, item.width)
  const continues = parent?.ordered && parent.ordered.delimiter === item.ordered?.delimiter
  const indent = parent?.indent ?? item.indent.replace(/^(?:\t| {1,2})/, '')
  const number = continues ? String(parent!.ordered!.number + 1) : ''
  const rewrite = rewriteMarker(line, item, indent, number)
  return {
    rewrite,
    renumbered: [
      ...renumberFollowing(text, line, continues ? parent : null),
      // The siblings left behind start a sub-list at 1, to break a paragraph, under the item's text.
      ...renumberFollowing(text, line, item, 1, rewrite.contentColumn - item.width)
    ]
  }
}

export const lineNumber = (text: string, offset: number): number =>
  text.slice(0, offset).split('\n').length - 1

/** The numbers of the lines that open list items, in order. */
export function itemLines(text: string, structure: MarkdownStructure): number[] {
  const starts = [...structure.listItemLineStarts(text)].sort((a, b) => a - b)
  return starts.map((start) => lineNumber(text, start))
}
