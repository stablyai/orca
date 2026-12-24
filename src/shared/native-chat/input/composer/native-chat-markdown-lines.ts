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

/** An opening fence, at the start of a line or of a list item's text on it. */
export function openingFence(line: string): Fence | null {
  const match = /^([ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?)(`{3,}|~{3,})(.*)$/.exec(line)
  // A backtick fence's info string has no backtick, so ```x``` on one line is inline code.
  if (!match || (match[2][0] === '`' && match[3].includes('`'))) {
    return null
  }
  return { marker: match[2], column: columns(match[1]) }
}

/** A closer may sit three columns into its container, or as deep as its opening fence. */
function closesFence(line: string, open: Fence, container: number): boolean {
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

export function parseListItem(line: string): ListItem | null {
  const match = /^([ \t]*)(?:([-*+])|(\d{1,9})([.)]))([ \t]+)/.exec(line)
  if (!match || THEMATIC_BREAK.test(line)) {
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
  indentedCode?: boolean
}

/** Every line from `from` with the fenced code block it opens, continues or closes. A block opened
 *  in a list item ends with the item, at the first non-blank line indented less than its text. */
export function* fencedLines(
  text: string,
  from = 0,
  options?: { respectIndentedCode?: boolean }
): Generator<FencedLine> {
  // The list items open at the line, innermost last.
  const items: Pick<ListItem, 'width' | 'contentColumn'>[] = []
  let block: FencedBlock | null = null
  // Whether the line above is paragraph text, which only some list items may interrupt.
  let paragraph = false
  // Whether the line above has paragraph text an indented line continues instead of opening code.
  let textInParagraph = false
  for (let start = from, index = 0; start <= text.length; index++) {
    const line = lineAt(text, start)
    start = line.end + 1
    const blank = line.text.trim() === ''
    const indent = columns(leadingSpace(line.text))
    if (block && !blank && indent < block.container) {
      block = null
    }
    if (block) {
      const closes = closesFence(line.text, block.fence, block.container)
      yield { line, index, block, closes }
      block = closes ? null : block
      paragraph = false
      textInParagraph = false
      continue
    }
    // Editing accepts deeply indented fences. Readers can instead treat them as literal code
    // without losing the list stack needed for the following lines.
    const margin = items.at(-1)?.contentColumn ?? 0
    if (options?.respectIndentedCode && !blank && indent >= margin + 4) {
      // The caller already handles top-level indented code, including trimmed drafts.
      const indentedCode = margin > 0 && !textInParagraph
      yield { line, index, block: null, closes: false, indentedCode }
      textInParagraph = !indentedCode
      continue
    }
    const listed = blank ? null : parseListItem(line.text)
    // A new list may break into a paragraph only with a non-empty item, numbered 1 when ordered.
    const startsAtOne =
      listed?.ordered?.number === 1 &&
      (!options?.respectIndentedCode || listed.ordered.digits === 1)
    const item: ListItem | null =
      listed &&
      paragraph &&
      !items.some((open) => open.width === listed.width) &&
      ((listed.ordered && !startsAtOne) || line.text.slice(listed.contentStart).trim() === '')
        ? null
        : listed
    while (!blank && items.length > 0 && items.at(-1)!.contentColumn > (item?.width ?? indent)) {
      items.pop()
    }
    if (item) {
      items.push(item)
    }
    const container = items.at(-1)?.contentColumn ?? 0
    // A Python traceback can underline a call with ~~~~^^ in indented code.
    let fence = options?.respectIndentedCode && listed && !item ? null : openingFence(line.text)
    if (
      fence?.marker[0] === '~' &&
      indent >= container + 4 &&
      /^[ \t]*~{3,}\^[~^]*[ \t]*$/.test(line.text)
    ) {
      fence = null
    }
    block = fence && { fence, open: line, container }
    const blockLine =
      !blank &&
      !fence &&
      !THEMATIC_BREAK.test(line.text) &&
      !/^ {0,3}#{1,6}(?:[ \t]|$)/.test(line.text)
    paragraph = blockLine && !item
    const itemRest = item ? line.text.slice(item.contentStart) : ''
    const itemText =
      item !== null &&
      !/^ {0,3}#{1,6}(?:[ \t]|$)/.test(itemRest) &&
      (itemRest.trim() !== '' || item.task)
    textInParagraph = blockLine && (item ? itemText : true)
    yield { line, index, block, closes: false }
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
