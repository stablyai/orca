import { htmlOpening, LONE_TAG } from './native-chat-markdown-html'

// A lone tag's HTML runs to the next blank line.
const LONE_HTML = [LONE_TAG, null] as const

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

/** The indent of `line` up to column `boundary`, as `cut` characters, and the `to` spaces that
 *  replace it. Past that column the line keeps its whitespace as written, so a code line's tab
 *  stays a tab; a tab across the boundary gives the columns past it as spaces, as Markdown reads
 *  them. */
export function reindent(
  line: string,
  boundary: number,
  to: number
): { cut: number; indent: string } {
  const space = leadingSpace(line)
  let cut = 0
  while (cut < space.length && columns(space.slice(0, cut)) < boundary) {
    cut++
  }
  const over = Math.max(0, columns(space.slice(0, cut)) - boundary)
  return { cut, indent: ' '.repeat(Math.max(0, to + over)) }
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

export type LineBlock = { start: number; end: number; lines: string[] }

/** The whole lines the selection touches. */
export function lineBlock(text: string, start: number, end: number): LineBlock {
  const probe = end > start && text[end - 1] === '\n' ? end - 1 : end
  const blockStart = start === 0 ? 0 : text.lastIndexOf('\n', start - 1) + 1
  const newline = text.indexOf('\n', probe)
  const blockEnd = newline === -1 ? text.length : newline
  return { start: blockStart, end: blockEnd, lines: text.slice(blockStart, blockEnd).split('\n') }
}

/** Where a bare caret goes once the lines of its block are replaced, one for one: as far from its
 *  line's end as it was, and never before the line's start. */
export function caretInLines(
  text: string,
  caret: number,
  blockStart: number,
  lines: readonly string[]
): number {
  const index = text.slice(blockStart, caret).split('\n').length - 1
  const newline = text.indexOf('\n', caret)
  const fromEnd = (newline === -1 ? text.length : newline) - caret
  const lineStart =
    blockStart + lines.slice(0, index).reduce((sum, line) => sum + line.length + 1, 0)
  return Math.max(lineStart, lineStart + lines[index].length - fromEnd)
}

/** A fence's marker (```` ``` ```` or `~~~`, three or more) and the column it starts at. */
export type Fence = { marker: string; column: number }

/** An opening fence, at the start of a line or of a list item's text on it. */
export function openingFence(line: string): Fence | null {
  const match = /^([ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?)(`{3,}|~{3,})(.*)$/.exec(line)
  // A backtick fence's info string has no backtick, so ```x``` on one line is inline code.
  if (!match || (match[2][0] === '`' && match[3].includes('`'))) {
    return null
  }
  return { marker: match[2], column: columns(match[1]) }
}

/** A closer may sit three columns into its container, or as deep as its opening fence. Exported
 *  for the composer's chunking, which finds the same closers. */
export function closesFence(line: string, open: Fence, container = 0): boolean {
  const match = /^([ \t]*)(`{3,}|~{3,})[ \t]*$/.exec(line)
  return (
    match !== null &&
    match[2][0] === open.marker[0] &&
    match[2].length >= open.marker.length &&
    columns(match[1]) <= Math.max(open.column, container + 3)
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

// `* * *` and `- - -` are rules, not items.
const THEMATIC_BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/
// A heading, a quote or a rule starts a block of its own, ending a paragraph above.
const BLOCK_START = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|>|([-*_])(?:[ \t]*\1){2,}[ \t]*$)/

export function parseListItem(line: string): ListItem | null {
  const match = /^([ \t]*)(?:([-*+])|(\d{1,9})([.)]))([ \t]+)/.exec(line)
  if (!match || THEMATIC_BREAK.test(line)) {
    return null
  }
  const [head, indent, bullet, digits, delimiter, space] = match
  // A box alone at the line's end is a task only with text on the lines below; this line's own
  // edits keep it as the item's text, so a line break after it keeps it.
  const task = /^\[[ xX]\][ \t]+/.exec(line.slice(head.length))
  const width = columns(indent)
  const markerEnd = width + (bullet ? 1 : digits.length + 1)
  const padding = columns(space, markerEnd)
  // An empty item's text, if any comes, starts one past the marker however many spaces follow it.
  const empty = /^[ \t]*$/.test(line.slice(head.length))
  return {
    indent,
    width,
    bullet: bullet ?? '',
    ordered: digits ? { number: Number(digits), digits: digits.length, delimiter } : null,
    task: Boolean(task),
    contentStart: head.length + (task ? task[0].length : 0),
    // Wider padding than four columns starts indented code, so the content sits one past the marker.
    contentColumn: markerEnd + (!empty && padding >= 1 && padding <= 4 ? padding : 1)
  }
}

const BARE_MARKER = /^[ \t]*(?:[-*+]|\d{1,9}[.)])$/

/** The item a line opens, a marker alone on it included: that opens an empty item, whose text
 *  would start at the line's end. */
export function parseLineItem(line: string): ListItem | null {
  const bare = BARE_MARKER.test(line)
  const item = parseListItem(bare ? `${line} ` : line)
  return item && bare ? { ...item, contentStart: line.length } : item
}

export type FencedBlock = {
  fence: Fence
  open: Line
  /** The column the text of the list item holding the block starts at; 0 outside a list. */
  container: number
}

export type FencedLine = {
  line: Line
  index: number
  block: FencedBlock | null
  closes: boolean
  /** The list item the line opens; a marker that cannot break into the paragraph above is text. */
  item: ListItem | null
}

/** Every line from `from` with the fenced code block it opens, continues or closes. A block opened
 *  in a list item ends with the item, at the first non-blank line indented less than its text. */
export function* fencedLines(
  text: string,
  from = 0,
  /** Whether a fence-like line opens a block; one inside HTML, say, is HTML text. */
  opens: (line: Line) => boolean = () => true
): Generator<FencedLine> {
  // The list items open at the line, innermost last.
  const items: Pick<ListItem, 'width' | 'contentColumn'>[] = []
  let block: FencedBlock | null = null
  // The item the line above opened with nothing after its marker.
  let bareItem: (typeof items)[number] | null = null
  // Whether the line above is paragraph text, which only some list items may interrupt.
  let paragraph = false
  // Whether the line above is paragraph text, an item's included, which a lazy line goes on with.
  let prose = false
  // The HTML block the line above is in: what closes it (null: a blank line), and the list item
  // holding it, with which it ends.
  let html: { closes: RegExp | null; holder: (typeof items)[number] | undefined } | null = null
  for (let start = from, index = 0; start <= text.length; index++) {
    const line = lineAt(text, start)
    start = line.end + 1
    // Only spaces and tabs are blank; a no-break space is text.
    const blank = /^[ \t]*$/.test(line.text)
    const indent = columns(leadingSpace(line.text))
    if (block && !blank && indent < block.container) {
      block = null
    }
    if (block) {
      const closes = closesFence(line.text, block.fence, block.container)
      yield { line, index, block, closes, item: null }
      block = closes ? null : block
      paragraph = false
      prose = false
      continue
    }
    // Four columns past the text of the item holding it, a marker or fence is indented code, or
    // text going on with a paragraph.
    const holder = items.findLast((open) => open.contentColumn <= indent)?.contentColumn ?? 0
    const listed = blank || indent - holder >= 4 ? null : parseLineItem(line.text)
    // A checkbox alone is no task but the item's text, so its item is not empty.
    const empty = (open: ListItem) =>
      !open.task && /^[ \t]*$/.test(line.text.slice(open.contentStart))
    // A new list may break into a paragraph only with a non-empty item, numbered 1 when ordered.
    const item: ListItem | null =
      listed &&
      paragraph &&
      !items.some((open) => open.width === listed.width) &&
      ((listed.ordered && listed.ordered.number !== 1) || empty(listed))
        ? null
        : listed
    const fenceLike = openingFence(line.text)
    let fence: Fence | null =
      fenceLike && opens(line) && (item || fenceLike.column - holder <= 3) ? fenceLike : null
    // A line that only goes on with the paragraph above stays in the items that hold it.
    const lazy: boolean =
      prose && !item && !fence && !BLOCK_START.test(line.text) && !htmlOpening(line.text)
    // An item that opens empty holds nothing past a blank line right after it.
    if (blank && bareItem && items.at(-1) === bareItem) {
      items.pop()
    }
    bareItem = item && empty(item) ? item : null
    while (
      !blank &&
      !lazy &&
      items.length > 0 &&
      items.at(-1)!.contentColumn > (item?.width ?? indent)
    ) {
      items.pop()
    }
    if (item) {
      items.push(item)
    }
    const container = items.at(-1)?.contentColumn ?? 0
    // A Python traceback can underline a call with ~~~~^^ in indented code.
    if (
      fence?.marker[0] === '~' &&
      indent >= container + 4 &&
      /^[ \t]*~{3,}\^[~^]*[ \t]*$/.test(line.text)
    ) {
      fence = null
    }
    if (
      html &&
      ((blank && html.closes === null) || (html.holder && !items.includes(html.holder)))
    ) {
      html = null
    }
    const content = item ? line.text.slice(item.contentStart) : line.text
    // Indented code is no paragraph either, unless it is itself a lazy line.
    const code: boolean = !item && !lazy && indent >= container + 4
    const inHtml: boolean = html !== null
    if (html?.closes?.test(line.text)) {
      html = null
    }
    // A lone tag opens HTML too, where it starts a block rather than going on with a paragraph.
    const opening: ReturnType<typeof htmlOpening> =
      inHtml || blank || fence || code
        ? undefined
        : (htmlOpening(content) ?? (LONE_TAG.test(content) && !lazy ? LONE_HTML : undefined))
    if (opening) {
      html = opening[1]?.test(content) ? null : { closes: opening[1], holder: items.at(-1) }
    }
    prose =
      !blank &&
      !fence &&
      !code &&
      !inHtml &&
      !opening &&
      content.trim() !== '' &&
      !BLOCK_START.test(content)
    block = fence && { fence, open: line, container }
    paragraph =
      !blank &&
      !item &&
      !fence &&
      !inHtml &&
      !opening &&
      // A quote's paragraph is in the quote: an item after it starts the list whatever its number.
      !BLOCK_START.test(line.text)
    yield { line, index, block, closes: false, item }
  }
}

/** The starts of every line inside a fenced code block or closing one. */
export function fencedLineStarts(text: string, opens?: (line: Line) => boolean): Set<number> {
  const starts = new Set<number>()
  for (const { line, block } of fencedLines(text, 0, opens)) {
    if (block && block.open.start !== line.start) {
      starts.add(line.start)
    }
  }
  return starts
}
