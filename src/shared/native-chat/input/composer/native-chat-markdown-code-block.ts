import {
  at,
  INDENT,
  leadingSpace,
  lineAt,
  mapOffset,
  type Line,
  type MarkdownTextChange,
  type MarkdownTextEdit
} from './native-chat-markdown-lines'

export function openingFence(line: string): string | null {
  const match = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line)
  // A backtick fence's info string has no backtick, so ```x``` on one line is inline code.
  return match && !(match[1][0] === '`' && match[2].includes('`')) ? match[1] : null
}

export function closesFence(line: string, fence: string): boolean {
  const match = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line)
  return match !== null && match[1][0] === fence[0] && match[1].length >= fence.length
}

export type CodeBlockLine = { fence: string; open: Line; kind: 'open' | 'body' | 'close' }

/** The fenced code block the line holding `offset` belongs to, read from the top of the text. */
export function markdownCodeBlockAt(text: string, offset: number): CodeBlockLine | null {
  const target = lineAt(text, offset).start
  let open: { fence: string; line: Line } | null = null
  for (let start = 0; ;) {
    const line = lineAt(text, start)
    if (!open) {
      const fence = openingFence(line.text)
      if (line.start === target) {
        return fence ? { fence, open: line, kind: 'open' } : null
      }
      open = fence ? { fence, line } : null
    } else {
      const closing = closesFence(line.text, open.fence)
      if (line.start === target) {
        return { fence: open.fence, open: open.line, kind: closing ? 'close' : 'body' }
      }
      open = closing ? null : open
    }
    start = line.end + 1
  }
}

/** Enter in a code block: a line that keeps the indent, or two blank lines at the end of an
 *  unclosed block leave it, closing its fence. Null on the closing fence. */
export function codeLineBreak(
  text: string,
  start: number,
  end: number,
  block: CodeBlockLine
): MarkdownTextEdit | null {
  // A closing fence has ended the block, so Enter there sends as anywhere outside code.
  if (block.kind === 'close') {
    return null
  }
  const line = lineAt(text, start)
  const before = text.slice(line.start, start)
  const above = line.start > 0 ? lineAt(text, line.start - 1) : null
  if (
    block.kind === 'body' &&
    start === end &&
    before.trim() === '' &&
    text.slice(start).trim() === '' &&
    above &&
    above.start > block.open.start &&
    above.text.trim() === ''
  ) {
    const close = `\n${leadingSpace(block.open.text)}${block.fence}\n`
    const from = above.start - 1
    return {
      changes: [{ from, to: text.length, text: close }],
      selection: at(from + close.length)
    }
  }
  const inserted = `\n${leadingSpace(before)}`
  return {
    changes: [{ from: start, to: end, text: inserted }],
    selection: at(start + inserted.length)
  }
}

export function indentCode(
  text: string,
  start: number,
  end: number,
  block: CodeBlockLine,
  outdent: boolean
): MarkdownTextEdit | null {
  // A selection ending at a line's start leaves that line alone, as in a code editor.
  const stop = end > start && lineAt(text, end).start === end ? end - 1 : end
  const last = stop === start ? block : markdownCodeBlockAt(text, stop)
  if (block.kind !== 'body' || last?.kind !== 'body' || last.open.start !== block.open.start) {
    return null
  }
  if (start === end && !outdent) {
    return {
      changes: [{ from: start, to: start, text: INDENT }],
      selection: at(start + INDENT.length)
    }
  }
  const changes: MarkdownTextChange[] = []
  for (let line = lineAt(text, start); ; line = lineAt(text, line.end + 1)) {
    if (!outdent && line.text !== '') {
      changes.push({ from: line.start, to: line.start, text: INDENT })
    }
    const removed = outdent ? /^(?: {1,2}|\t)/.exec(line.text)?.[0] : undefined
    if (removed) {
      changes.push({ from: line.start, to: line.start + removed.length, text: '' })
    }
    if (line.end >= stop) {
      break
    }
  }
  return changes.length === 0
    ? null
    : { changes, selection: { start: mapOffset(changes, start), end: mapOffset(changes, end) } }
}
