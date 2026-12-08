/** A replacement in the text as it was; an edit's changes never overlap. */
export type MarkdownTextChange = { from: number; to: number; text: string }

export type Line = { start: number; end: number; text: string }

export function lineAt(text: string, offset: number): Line {
  // lastIndexOf clamps -1 to 0, which would find a newline at the very start.
  const start = offset === 0 ? 0 : text.lastIndexOf('\n', offset - 1) + 1
  const newline = text.indexOf('\n', offset)
  const end = newline === -1 ? text.length : newline
  return { start, end, text: text.slice(start, end) }
}

export function leadingSpace(text: string): string {
  return /^[ \t]*/.exec(text)![0]
}

// Tabs stop every four columns, as Markdown counts them.
export function columns(space: string, from = 0): number {
  let column = from
  for (const char of space) {
    column = char === '\t' ? column + 4 - (column % 4) : column + 1
  }
  return column - from
}

/** Where `offset` lands after the sorted changes; one inside a replaced range goes to its end. */
export function mapOffset(changes: readonly MarkdownTextChange[], offset: number): number {
  let shift = 0
  for (const change of changes) {
    if (change.from > offset) {
      break
    }
    if (change.to > offset) {
      return change.from + shift + change.text.length
    }
    shift += change.text.length - (change.to - change.from)
  }
  return offset + shift
}

/** A fence's marker (```` ``` ```` or `~~~`, three or more) and the column it starts at. */
export type Fence = { marker: string; column: number }

/** An opening fence, at the start of a line or of the text of the list items on it. */
export function openingFence(line: string): Fence | null {
  const match = /^([ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*)(`{3,}|~{3,})(.*)$/.exec(line)
  // A backtick fence's info string has no backtick, so ```x``` on one line is inline code.
  if (!match || (match[2][0] === '`' && match[3].includes('`'))) {
    return null
  }
  return { marker: match[2], column: columns(match[1]) }
}

/** Indented four or more columns past the text it sits in, a fence line is code, not a close. */
export function closesFence(line: string, { fence, container }: FencedBlock): boolean {
  const match = /^([ \t]*)(`{3,}|~{3,})[ \t]*$/.exec(line)
  return (
    match !== null &&
    match[2][0] === fence.marker[0] &&
    match[2].length >= fence.marker.length &&
    columns(match[1]) <= container + 3
  )
}

/** A list item's marker and where its text starts. */
export type ListItem = {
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

// The characters a list item's marker can start with.
const MARKER_STARTS = '-*+0123456789'
const HEADING_OR_QUOTE = /^(?:#{1,6}(?:[ \t]|$)|>)/
const UNDERLINE = /^(?:=+|-+)[ \t]*$/
// `* * *` and `- - -` are rules, not items.
const THEMATIC_BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/

/** A list item as the list keys see it: a marker with nothing after it is still being typed. */
export function parseListItem(line: string): ListItem | null {
  const item = THEMATIC_BREAK.test(line) ? null : listItemAt(line)
  return item && /[ \t]/.test(line.slice(item.indent.length, item.contentStart)) ? item : null
}

/** Where the thematic break that ends `line` starts, at its first mark; Infinity when none does.
 *  Found from the end, so a line of a thousand markers isn't rescanned for each one. */
function ruleStart(line: string): number {
  let mark = ''
  let marks = 0
  let start = Infinity
  for (let at = line.length - 1; at >= 0; at--) {
    const char = line[at]
    if (char === ' ' || char === '\t') {
      continue
    }
    mark ||= char
    if (char !== mark || !'-*_'.includes(char)) {
      break
    }
    marks++
    start = at
  }
  return marks >= 3 ? start : Infinity
}

/** The list item `line` starts with, when `line` starts at column `from` and isn't a thematic
 *  break; a bare marker is one. */
function listItemAt(line: string, from = 0): ListItem | null {
  const match = /^([ \t]*)(?:([-*+])|(\d{1,9})([.)]))([ \t]+|$)/.exec(line)
  if (!match) {
    return null
  }
  const [head, indent, bullet, digits, delimiter, space] = match
  const task = /^\[[ xX]\](?:[ \t]+|$)/.exec(line.slice(head.length))
  const width = from + columns(indent, from)
  const markerEnd = width + (bullet ? 1 : digits.length + 1)
  const padding = columns(space, markerEnd)
  return {
    indent,
    width,
    bullet: bullet ?? '',
    ordered: digits ? { number: Number(digits), digits: digits.length, delimiter } : null,
    task: Boolean(task),
    contentStart: head.length + (task ? task[0].length : 0),
    // An empty item, or one whose text is indented code past four columns of padding, has its
    // content one past the marker.
    contentColumn: markerEnd + (padding <= 4 && head.length < line.length ? padding : 1)
  }
}

export type FencedBlock = {
  fence: Fence
  open: Line
  /** The column the text of the list item holding the block starts at; 0 outside a list. */
  container: number
}

export type FencedLine = { line: Line; index: number; block: FencedBlock | null; closes: boolean }

/** Whether a block quote's line is paragraph text, given whether the line above is a quote's. Four
 *  or more columns past the `>`, text is indented code unless it runs on a paragraph. */
function quoteText(line: string, quoted: boolean): boolean {
  const match = /^>[ \t]?([ \t]*)(\S.*)?$/.exec(line)
  if (!match?.[2]) {
    return false
  }
  return columns(match[1]) > 3 ? quoted : !/^(?:`{3}|~{3}|#{1,6}(?:[ \t]|$))/.test(match[2])
}

/** What the lines above leave open outside a fenced code block. */
type Containers = {
  /** The list items, innermost last. An item is empty until a line gives it text. */
  items: { contentColumn: number; empty: boolean }[]
  /** Whether the line above ends in paragraph text, which only some list items may interrupt. */
  prose: boolean
  /** Whether that text is in a block quote, which this scan doesn't track, so a line can only run
   *  on into it lazily. */
  quoted: boolean
}

/** Reads a non-blank line outside a fenced code block into `open`, returning the block it opens. */
function readLine(line: Line, open: Containers): FencedBlock | null {
  const { items, prose, quoted } = open
  const space = leadingSpace(line.text)
  const indent = columns(space)
  let depth = items.length
  while (depth > 0 && items[depth - 1].contentColumn > indent) {
    depth--
  }
  // The line is in that item, or runs on into the items past it, so they aren't empty.
  if (depth > 0) {
    items[depth - 1].empty = false
  }
  // In the same container as paragraph text above it, a line breaks into that paragraph rather
  // than running on into it lazily.
  const interrupting = prose && !quoted && depth === items.length
  let container = depth > 0 ? items[depth - 1].contentColumn : 0
  // The items the line's markers open; an item's text can start with another item.
  let markers = 0
  let at = space.length
  let column = indent
  // `- * * *` is an item holding a rule.
  const rule = ruleStart(line.text)
  // Four or more columns past the text it sits in, a marker is indented code or paragraph text.
  while (column <= container + 3 && at < rule) {
    const item = MARKER_STARTS.includes(line.text[at] ?? ' ')
      ? listItemAt(line.text.slice(at), column)
      : null
    // A new list may break into a paragraph only with a non-empty item, numbered 1 when ordered.
    if (
      !item ||
      (markers === 0 &&
        interrupting &&
        ((item.ordered && item.ordered.number !== 1) ||
          line.text.slice(at + item.contentStart).trim() === ''))
    ) {
      break
    }
    // A marker ends the items the line isn't indented into.
    while (markers === 0 && items.length > depth) {
      items.pop()
    }
    items.push({ contentColumn: item.contentColumn, empty: false })
    markers++
    container = item.contentColumn
    // On to the item's text; a checkbox starts its paragraph, so the text starts at the checkbox.
    const next = item.task ? line.text.indexOf('[', at) : at + item.contentStart
    column += columns(line.text.slice(at, next), column)
    at = next
  }
  const rest = line.text.slice(at)
  const empty = markers > 0 && rest.trim() === ''
  const code = column > container + 3
  // A fence starts the text; after a marker that opened no item it is paragraph text.
  const fence = code ? null : openingFence(rest)
  const block =
    fence && fence.column === 0
      ? { fence: { marker: fence.marker, column }, open: line, container }
      : null
  const quote = !code && rest[0] === '>' && quoteText(rest, quoted)
  // Indented code can't continue a paragraph, and an underline makes the paragraph a heading.
  const words =
    !block &&
    !empty &&
    (code
      ? prose && markers === 0
      : at < rule &&
        !HEADING_OR_QUOTE.test(rest) &&
        !(interrupting && markers === 0 && UNDERLINE.test(rest)))
  if (markers === 0 && !(prose && words)) {
    // Unless paragraph text runs on into it, a less indented line ends the items past it.
    while (items.length > depth) {
      items.pop()
    }
  }
  const innermost = items.at(-1)
  if (markers > 0 && innermost) {
    innermost.empty = empty
  }
  open.quoted = quote || (quoted && words && markers === 0)
  open.prose = words || quote
  return block
}

/** Every line from `from` with the fenced code block it opens, continues or closes. A block opened
 *  in a list item ends with the item, at the first non-blank line indented less than its text. */
export function* fencedLines(text: string, from = 0): Generator<FencedLine> {
  const open: Containers = { items: [], prose: false, quoted: false }
  let block: FencedBlock | null = null
  for (let start = from, index = 0; start <= text.length; index++) {
    const line = lineAt(text, start)
    start = line.end + 1
    const blank = line.text.trim() === ''
    if (block && !blank && columns(leadingSpace(line.text)) < block.container) {
      block = null
    }
    if (block) {
      const closes = closesFence(line.text, block)
      yield { line, index, block, closes }
      block = closes ? null : block
    } else if (blank) {
      yield { line, index, block, closes: false }
      // An item can start with one blank line, not two, so an empty one ends here.
      while (open.items.at(-1)?.empty) {
        open.items.pop()
      }
      open.prose = false
      open.quoted = false
    } else {
      block = readLine(line, open)
      yield { line, index, block, closes: false }
    }
  }
}

/** The starts of every line inside a fenced code block or closing one. */
export function fencedLineStarts(text: string): Set<number> {
  const starts = new Set<number>()
  for (const { line, block } of fencedLines(text)) {
    if (block && block.open.start !== line.start) {
      starts.add(line.start)
    }
  }
  return starts
}
