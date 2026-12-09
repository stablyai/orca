import {
  closesFence,
  lineAt,
  mapOffset,
  openingFence,
  type Fence,
  type Line
} from './native-chat-markdown-lines'
import type { MarkdownTextEdit } from './native-chat-markdown-line-edits'

/** The lines the selection touches; a selection ending at a line's start leaves that line out. */
export function selectedLines(text: string, from: number, to: number): Line[] {
  const stop = to > from && lineAt(text, to).start === to ? to - 1 : to
  const lines: Line[] = []
  for (let line = lineAt(text, from); ; line = lineAt(text, line.end + 1)) {
    lines.push(line)
    if (line.end >= stop) {
      return lines
    }
  }
}

export function codeBlockEdit(text: string, from: number, to: number): MarkdownTextEdit {
  const lines = selectedLines(text, from, to)
  const first = lines[0]
  const last = lines.at(-1)!
  const fences = enclosingFences(text, lines)
  if (fences) {
    const changes = [
      { from: fences[0].start, to: first.start, text: '' },
      { from: last.end, to: fences[1].end, text: '' }
    ]
    return { changes, selection: { start: mapOffset(changes, from), end: mapOffset(changes, to) } }
  }
  if (from === to && first.text.trim() === '') {
    const changes = [{ from: first.start, to: first.end, text: '```\n\n```' }]
    return { changes, selection: { start: first.start + 4, end: first.start + 4 } }
  }
  // Longer than any backtick fence inside, so a selected fence line cannot close the block.
  const longest = Math.max(
    2,
    ...lines.map((line) => /^[ \t]*(`{3,})/.exec(line.text)?.[1].length ?? 0)
  )
  const fence = '`'.repeat(longest + 1)
  const changes = [
    { from: first.start, to: first.start, text: `${fence}\n` },
    { from: last.end, to: last.end, text: `\n${fence}` }
  ]
  // Through the opening fence only, so a caret at the last line's end stays before the closing one.
  const opening = changes.slice(0, 1)
  return { changes, selection: { start: mapOffset(opening, from), end: mapOffset(opening, to) } }
}

/** The fence lines right around the selected ones, when they open and close the same block. */
function enclosingFences(text: string, lines: readonly Line[]): [Line, Line] | null {
  const first = lines[0]
  const last = lines.at(-1)!
  if (first.start === 0 || last.end === text.length) {
    return null
  }
  let open: { fence: Fence; start: number } | null = null
  for (let line = lineAt(text, 0); line.start < first.start; line = lineAt(text, line.end + 1)) {
    if (!open) {
      const fence = openingFence(line.text)
      open = fence && { fence, start: line.start }
    } else if (closesFence(line.text, open.fence)) {
      open = null
    }
  }
  const opening = lineAt(text, first.start - 1)
  const closing = lineAt(text, last.end + 1)
  // A fence after a list marker belongs to the item, which removing the line would drop.
  if (
    open?.start !== opening.start ||
    !/^[ \t]*[`~]/.test(opening.text) ||
    lines.some((line) => closesFence(line.text, open.fence)) ||
    !closesFence(closing.text, open.fence)
  ) {
    return null
  }
  return [opening, closing]
}
