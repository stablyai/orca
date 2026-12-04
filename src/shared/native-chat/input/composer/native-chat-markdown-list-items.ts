import {
  closesFence,
  fencedLineStarts,
  type Fence,
  columns,
  leadingSpace,
  lineAt,
  openingFence,
  type Line,
  type MarkdownTextChange
} from './native-chat-markdown-lines'

type ListItem = {
  indent: string
  width: number
  bullet: string
  ordered: { number: number; digits: number; delimiter: string } | null
  task: boolean
  /** Where the item's text starts: after its marker, spacing and checkbox. */
  contentStart: number
  /** The column a nested item's marker moves to. */
  contentColumn: number
}

function parseListItem(line: string): ListItem | null {
  const match = /^([ \t]*)(?:([-*+])|(\d{1,9})([.)]))([ \t]+)/.exec(line)
  if (!match) {
    return null
  }
  const [head, indent, bullet, digits, delimiter, space] = match
  const task = /^\[[ xX]\](?:[ \t]+|$)/.exec(line.slice(head.length))
  const width = columns(indent)
  const markerEnd = width + (bullet ? 1 : digits.length + 1)
  const padding = columns(space, markerEnd)
  return {
    indent,
    width,
    bullet: bullet ?? '',
    ordered: digits ? { number: Number(digits), digits: digits.length, delimiter } : null,
    task: Boolean(task),
    contentStart: head.length + (task ? task[0].length : 0),
    // Wider padding than four columns starts indented code, so the content sits one past the marker.
    contentColumn: markerEnd + (padding >= 1 && padding <= 4 ? padding : 1)
  }
}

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
 *  left of `width`. Blank lines are skipped; fenced code bodies count as deeper than anything. */
function* linesUnder(text: string, line: Line, width: number): Generator<[Line, number]> {
  // An item whose text opens a fence owns the code below it, up to its close.
  let fence: Fence | null = openingFence(line.text)
  for (let start = line.end + 1; start <= text.length;) {
    const below = lineAt(text, start)
    start = below.end + 1
    if (fence) {
      fence = closesFence(below.text, fence) ? null : fence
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
    fence = openingFence(below.text)
    yield [below, indent]
  }
}

/** Renumbers the ordered items after `line` in `item`'s list, from `next`, until the list ends. */
function renumberFollowing(
  text: string,
  line: Line,
  item: ListItem | null,
  next = (item?.ordered?.number ?? 0) + 2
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
    const { digits } = sibling.ordered
    const from = below.start + sibling.indent.length
    const number = String(next++).padStart(digits, '0')
    if (number !== text.slice(from, from + digits)) {
      changes.push({ from, to: from + digits, text: number })
      // 9 to 10 moves the item's text a column, and what is nested under it with it.
      changes.push(...shiftChildren(text, below, sibling.width, number.length - digits))
    }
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
  return [...linesUnder(text, line, width)].map(([below]) => {
    const space = leadingSpace(below.text)
    // Spaces from here on, so a tab can't swallow or hide part of the step.
    const kept = Math.max(columns(space) + delta, 0)
    return { from: below.start, to: below.start + space.length, text: ' '.repeat(kept) }
  })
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
  return [
    { from: line.start, to: line.end, text: parent ? nextMarker(parent) : '' },
    ...renumberFollowing(text, line, parent)
  ]
}

type Move = { indent: string; number: string; renumbered: MarkdownTextChange[] }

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
  // An empty number keeps the item's own marker.
  const replaced = item.indent.length + (move.number ? item.ordered!.digits : 0)
  return [
    { from: line.start, to: line.start + replaced, text: move.indent + move.number },
    // Nested lines follow the item's text, which a wider or narrower number also moves.
    ...shiftChildren(
      text,
      line,
      item.width,
      columns(move.indent) -
        item.width +
        (move.number ? move.number.length - item.ordered!.digits : 0)
    ),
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
      indent: child?.indent ?? above.indent + ' '.repeat(above.contentColumn - above.width),
      number: item.ordered ? String(continues ? child!.ordered!.number + 1 : 1) : '',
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
  return {
    indent: parent?.indent ?? item.indent.replace(/^(?:\t| {1,2})/, ''),
    number: continues ? String(parent!.ordered!.number + 1) : '',
    renumbered: [
      ...renumberFollowing(text, line, continues ? parent : null),
      // The siblings left behind now start a sub-list, which must start at 1 to break a paragraph.
      ...renumberFollowing(text, line, item, 1)
    ]
  }
}
