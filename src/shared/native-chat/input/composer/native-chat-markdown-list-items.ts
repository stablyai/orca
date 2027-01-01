import {
  columns,
  fencedLines,
  fencedLineStarts,
  leadingSpace,
  lineAt,
  parseListItem,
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
  const isPadded = ({ ordered }: ListItem): boolean =>
    !!ordered && ordered.digits > String(ordered.number).length
  const changes: MarkdownTextChange[] = []
  for (const [below, indent] of linesUnder(text, line, item.width - 1)) {
    if (indent > item.width) {
      continue
    }
    const sibling = parseListItem(below.text)
    if (sibling?.ordered?.delimiter !== delimiter) {
      break
    }
    // Only a list written as 08, 09 keeps its zeros; 10 back to 9 needs none.
    const width = isPadded(item) || isPadded(sibling) ? sibling.ordered.digits : 0
    const number = String(next++).padStart(width, '0')
    const shifted = indentDelta === 0 ? sibling.indent : shiftIndent(below, indentDelta).text
    const { change, contentColumn } = rewriteMarker(below, sibling, shifted, number)
    if (change.text !== text.slice(change.from, change.to)) {
      changes.push(change)
    }
    // 9 to 10 moves the item's text a column, and what is nested under it with it.
    changes.push(
      ...shiftChildren(text, below, sibling.width, contentColumn - sibling.contentColumn)
    )
  }
  return changes
}

/** Shifts the lines nested under an item at `width` by `delta` columns, so they move with it. */
function shiftChildren(
  text: string,
  line: Line,
  width: number,
  delta: number
): MarkdownTextChange[] {
  if (delta === 0) {
    return []
  }
  // An empty line in nested code has no indent to move.
  const moved = [...linesUnder(text, line, width)].filter(([below]) => below.text !== '')
  return moved.map(([below]) => shiftIndent(below, delta))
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
  if (line.text.slice(item.contentStart).trim() !== '') {
    return [
      { from: caret, to: caret, text: `\n${nextMarker(item)}` },
      ...renumberFollowing(text, line, item)
    ]
  }
  // An empty item becomes the parent list's next item, or a plain empty line.
  const parent = parentItem(text, line, item.width)
  const marker = parent ? nextMarker(parent) : ''
  const promoted = parseListItem(marker)
  return [
    { from: line.start, to: line.end, text: marker },
    ...renumberFollowing(text, line, parent),
    // As on Shift+Tab, the remaining numbered siblings start a new list under this item.
    ...(promoted
      ? renumberFollowing(text, line, item, 1, promoted.contentColumn - item.width)
      : // A cancelled top-level step closes the gap it opened.
        parent
        ? []
        : renumberFollowing(text, line, item, item.ordered?.number))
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
    ...shiftChildren(text, line, item.width, contentColumn - item.contentColumn),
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
