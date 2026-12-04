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

export function openingFence(line: string): string | null {
  const match = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line)
  // A backtick fence's info string has no backtick, so ```x``` on one line is inline code.
  return match && !(match[1][0] === '`' && match[2].includes('`')) ? match[1] : null
}

export function closesFence(line: string, fence: string): boolean {
  const match = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line)
  return match !== null && match[1][0] === fence[0] && match[1].length >= fence.length
}
