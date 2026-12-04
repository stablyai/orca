/** Text lines and edits the composer's Markdown keys share. */

/** A replacement in the text as it was; an edit's changes never overlap. */
export type MarkdownTextChange = { from: number; to: number; text: string }

/** Plain-text edits for the composer's line keys, so the text stays exactly what the agent gets. */
export type MarkdownTextEdit = {
  changes: MarkdownTextChange[]
  /** In the edited text. */
  selection: { start: number; end: number }
  /** The caret is in a fenced code block, where Enter adds a line instead of sending. */
  codeBlock: boolean
}

/** One indent step for list items and code lines. */
export const INDENT = '  '

export type Line = { start: number; end: number; text: string }

export function lineAt(text: string, offset: number): Line {
  const start = text.lastIndexOf('\n', offset - 1) + 1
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

export function at(offset: number): { start: number; end: number } {
  return { start: offset, end: offset }
}

/** Where `offset` lands after the changes; one inside a replaced range goes to its end. */
export function mapOffset(changes: readonly MarkdownTextChange[], offset: number): number {
  let shift = 0
  for (const change of changes) {
    if (change.from > offset) {
      break
    }
    if (change.to <= offset) {
      shift += change.text.length - (change.to - change.from)
    } else {
      return change.from + shift + change.text.length
    }
  }
  return offset + shift
}
