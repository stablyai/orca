import {
  at,
  columns,
  leadingSpace,
  lineAt,
  type Line,
  type MarkdownTextChange,
  type MarkdownTextEdit
} from './native-chat-markdown-lines'
import { closesFence, openingFence } from './native-chat-markdown-code-block'

type ListItem = {
  indent: string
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
  const markerEnd = columns(indent) + (bullet ? 1 : digits.length + 1)
  const padding = columns(space, markerEnd)
  return {
    indent,
    bullet: bullet ?? '',
    ordered: digits ? { number: Number(digits), digits: digits.length, delimiter } : null,
    task: Boolean(task),
    contentStart: head.length + (task ? task[0].length : 0),
    // Wider padding than four columns starts indented code, so the content sits one past the marker.
    contentColumn: markerEnd + (padding >= 1 && padding <= 4 ? padding : 1)
  }
}

function numberText(number: number, digits: number): string {
  return String(number).padStart(digits, '0')
}

function nextMarker(item: ListItem): string {
  const marker = item.ordered
    ? `${numberText(item.ordered.number + 1, item.ordered.digits)}${item.ordered.delimiter}`
    : item.bullet
  return `${item.indent}${marker} ${item.task ? '[ ] ' : ''}`
}

/** The list items directly above a line, nearest first, until a line that isn't one. */
function* itemsAbove(text: string, line: Line): Generator<ListItem> {
  for (let start = line.start; start > 0;) {
    const above = lineAt(text, start - 1)
    const item = parseListItem(above.text)
    if (!item) {
      return
    }
    yield item
    start = above.start
  }
}

function parentItem(text: string, line: Line, width: number): ListItem | null {
  if (width === 0) {
    return null
  }
  for (const above of itemsAbove(text, line)) {
    if (columns(above.indent) < width) {
      return above
    }
  }
  return null
}

/** The lines after `line` under a marker at `width` columns, down to the first non-blank line at or
 *  left of `width`. Blank lines are skipped; fenced code bodies count as deeper than anything. */
function* linesUnder(text: string, line: Line, width: number): Generator<[Line, number]> {
  let fence: string | null = null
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

/** Renumbers the ordered items after `line` at `width`, from `next`, until the list ends. */
function renumberFollowing(
  text: string,
  line: Line,
  width: number,
  delimiter: string,
  next: number
): MarkdownTextChange[] {
  const changes: MarkdownTextChange[] = []
  for (const [below, indent] of linesUnder(text, line, width - 1)) {
    if (indent > width) {
      continue
    }
    const item = parseListItem(below.text)
    if (item?.ordered?.delimiter !== delimiter) {
      break
    }
    const from = below.start + item.indent.length
    const replacement = numberText(next++, item.ordered.digits)
    if (replacement !== text.slice(from, from + item.ordered.digits)) {
      changes.push({ from, to: from + item.ordered.digits, text: replacement })
      // 9 to 10 moves the item's text a column, and what is nested under it with it.
      changes.push(...shiftChildren(text, below, width, replacement.length - item.ordered.digits))
    }
  }
  return changes
}

/** Shift+Enter on a list item: the next item's marker, or an empty item ends the list. */
export function listLineBreak(text: string, start: number, end: number): MarkdownTextEdit | null {
  const line = lineAt(text, start)
  const item = start === end ? parseListItem(line.text) : null
  // A caret in or before the marker splits the line plainly.
  if (!item || start < line.start + item.contentStart) {
    return null
  }
  if (line.text.slice(item.contentStart).trim() === '') {
    return endList(text, line, item)
  }
  const inserted = `\n${nextMarker(item)}`
  const renumbered = item.ordered
    ? renumberFollowing(
        text,
        line,
        columns(item.indent),
        item.ordered.delimiter,
        item.ordered.number + 2
      )
    : []
  return {
    changes: [{ from: start, to: start, text: inserted }, ...renumbered],
    selection: at(start + inserted.length)
  }
}

/** An empty item ends its list: it becomes the parent list's next item, or a plain empty line. */
function endList(text: string, line: Line, item: ListItem): MarkdownTextEdit {
  const parent = parentItem(text, line, columns(item.indent))
  const replacement = parent ? nextMarker(parent) : ''
  const renumbered = parent?.ordered
    ? renumberFollowing(
        text,
        line,
        columns(parent.indent),
        parent.ordered.delimiter,
        parent.ordered.number + 2
      )
    : []
  return {
    changes: [{ from: line.start, to: line.end, text: replacement }, ...renumbered],
    selection: at(line.start + replacement.length)
  }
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
    if (delta > 0) {
      return { from: below.start, to: below.start, text: ' '.repeat(delta) }
    }
    let cut = 0
    let column = 0
    while (column < -delta && (below.text[cut] === ' ' || below.text[cut] === '\t')) {
      column = below.text[cut++] === '\t' ? column + 4 - (column % 4) : column + 1
    }
    // A tab wider than the step leaves its remainder as spaces.
    return {
      from: below.start,
      to: below.start + cut,
      text: ' '.repeat(Math.max(column + delta, 0))
    }
  })
}

function indentItem(
  text: string,
  line: Line,
  item: ListItem,
  caret: number
): MarkdownTextEdit | null {
  const width = columns(item.indent)
  let child: ListItem | undefined
  for (const above of itemsAbove(text, line)) {
    const aboveWidth = columns(above.indent)
    if (aboveWidth < width) {
      break
    }
    if (aboveWidth > width) {
      child = child && columns(child.indent) <= aboveWidth ? child : above
      continue
    }
    // Nests under the sibling above, joining its sub-list when it has one.
    const indent = child?.indent ?? above.indent + ' '.repeat(above.contentColumn - aboveWidth)
    const continues = child?.ordered && child.ordered.delimiter === item.ordered?.delimiter
    const number = item.ordered ? String(continues ? child!.ordered!.number + 1 : 1) : ''
    const replaced = item.indent.length + (item.ordered?.digits ?? 0)
    return lineMarkerEdit(line, replaced, indent + number, caret, [
      ...shiftChildren(text, line, width, columns(indent) - width),
      ...(item.ordered
        ? renumberFollowing(text, line, width, item.ordered.delimiter, item.ordered.number)
        : [])
    ])
  }
  // The first item has nothing to nest under.
  return null
}

function outdentItem(
  text: string,
  line: Line,
  item: ListItem,
  caret: number
): MarkdownTextEdit | null {
  if (item.indent === '') {
    return null
  }
  const width = columns(item.indent)
  const parent = parentItem(text, line, width)
  const indent = parent?.indent ?? item.indent.replace(/^(?:\t| {1,2})/, '')
  const continues = parent?.ordered && parent.ordered.delimiter === item.ordered?.delimiter
  const number = continues ? String(parent!.ordered!.number + 1) : ''
  const replaced = item.indent.length + (continues ? item.ordered!.digits : 0)
  return lineMarkerEdit(line, replaced, indent + number, caret, [
    ...shiftChildren(text, line, width, columns(indent) - width),
    ...(continues
      ? renumberFollowing(
          text,
          line,
          columns(parent!.indent),
          parent!.ordered!.delimiter,
          parent!.ordered!.number + 2
        )
      : []),
    // The siblings left behind now start a sub-list, which must start at 1 to break a paragraph.
    ...(item.ordered ? renumberFollowing(text, line, width, item.ordered.delimiter, 1) : [])
  ])
}

function lineMarkerEdit(
  line: Line,
  replaced: number,
  replacement: string,
  caret: number,
  following: MarkdownTextChange[]
): MarkdownTextEdit {
  const head = { from: line.start, to: line.start + replaced, text: replacement }
  const after =
    caret < head.to
      ? line.start + replacement.length
      : caret - head.to + head.from + replacement.length
  return { changes: [head, ...following], selection: at(after) }
}
/** Tab nests the item holding the caret under the one above; Shift+Tab moves it out a level. */
export function indentListItem(
  text: string,
  caret: number,
  outdent: boolean
): MarkdownTextEdit | null {
  const line = lineAt(text, caret)
  const item = parseListItem(line.text)
  if (!item) {
    return null
  }
  return outdent ? outdentItem(text, line, item, caret) : indentItem(text, line, item, caret)
}
