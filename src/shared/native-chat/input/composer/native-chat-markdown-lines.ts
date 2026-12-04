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

/** Indented more than three columns past its opening fence, a fence line is code, not a close. */
export function closesFence(line: string, open: Fence): boolean {
  const match = /^([ \t]*)(`{3,}|~{3,})[ \t]*$/.exec(line)
  return (
    match !== null &&
    match[2][0] === open.marker[0] &&
    match[2].length >= open.marker.length &&
    columns(match[1]) <= open.column + 3
  )
}

/** The starts of every line inside a fenced code block or closing one. */
export function fencedLineStarts(text: string): Set<number> {
  const starts = new Set<number>()
  let open: Fence | null = null
  for (let start = 0; start <= text.length;) {
    const line = lineAt(text, start)
    const fence: Fence | null = open ? null : openingFence(line.text)
    if (open) {
      starts.add(line.start)
    }
    if (fence) {
      open = fence
    } else if (open && closesFence(line.text, open)) {
      open = null
    }
    start = line.end + 1
  }
  return starts
}
