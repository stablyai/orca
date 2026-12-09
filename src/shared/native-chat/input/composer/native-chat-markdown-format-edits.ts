import { lineAt, mapOffset, type Line, type MarkdownTextChange } from './native-chat-markdown-lines'
import type { MarkdownTextEdit } from './native-chat-markdown-line-edits'

export type MarkdownInlineFormat = 'bold' | 'italic' | 'strike' | 'code'
export type MarkdownLineFormat = 'heading' | 'quote' | 'bulletList' | 'orderedList'
export type MarkdownFormat = MarkdownInlineFormat | MarkdownLineFormat | 'link' | 'codeBlock'

// Underscores keep italic apart from bold, so toggling one never eats the other's asterisks.
const DELIMITER: Record<Exclude<MarkdownInlineFormat, 'code'>, string> = {
  bold: '**',
  italic: '_',
  strike: '~~'
}

const LINE_PREFIX: Record<MarkdownLineFormat, RegExp> = {
  heading: /^#{1,6}[ \t]+/,
  quote: /^>[ \t]?/,
  bulletList: /^[-*+][ \t]+(?:\[[ xX]\][ \t]+)?/,
  orderedList: /^\d{1,9}[.)][ \t]+/
}
const LIST_PREFIX = /^(?:[-*+]|\d{1,9}[.)])[ \t]+/

/** The plain-text edit a formatting command makes: it wraps or unwraps the selection's Markdown,
 *  so the draft stays exactly what the agent receives. */
export function markdownFormatEdit(
  text: string,
  start: number,
  end: number,
  format: MarkdownFormat
): MarkdownTextEdit {
  const from = Math.min(start, end)
  const to = Math.max(start, end)
  switch (format) {
    case 'link':
      return linkEdit(text, from, to)
    case 'codeBlock':
      return codeBlockEdit(text, from, to)
    case 'code':
      return codeEdit(text, from, to)
    case 'bold':
    case 'italic':
    case 'strike':
      return inlineEdit(text, from, to, DELIMITER[format])
    case 'heading':
    case 'quote':
    case 'bulletList':
    case 'orderedList':
      return lineEdit(text, from, to, format)
  }
}

function edit(changes: MarkdownTextChange[], start: number, end: number): MarkdownTextEdit {
  return { changes, selection: { start, end } }
}

function inlineEdit(text: string, from: number, to: number, mark: string): MarkdownTextEdit {
  const size = mark.length
  if (text.slice(from - size, from) === mark && text.slice(to, to + size) === mark) {
    const changes = [
      { from: from - size, to: from, text: '' },
      { from: to, to: to + size, text: '' }
    ]
    return edit(changes, from - size, to - size)
  }
  const selected = text.slice(from, to)
  if (selected.length >= size * 2 && selected.startsWith(mark) && selected.endsWith(mark)) {
    const changes = [
      { from, to: from + size, text: '' },
      { from: to - size, to, text: '' }
    ]
    return edit(changes, from, to - size * 2)
  }
  if (from === to) {
    return edit([{ from, to, text: mark + mark }], from + size, from + size)
  }
  return wrapLines(text, from, to, () => [mark, mark])
}

/** Wraps each selected line's text, past its surrounding spaces, since a run cannot start with
 *  one and cannot cross a blank line. */
function wrapLines(
  text: string,
  from: number,
  to: number,
  wrap: (run: string) => [string, string]
): MarkdownTextEdit {
  const changes: MarkdownTextChange[] = []
  for (let line = lineAt(text, from); ; line = lineAt(text, line.end + 1)) {
    const start = Math.max(from, line.start)
    const stop = Math.min(to, line.end)
    const run = text.slice(start, stop)
    const lead = run.length - run.trimStart().length
    const trail = run.length - run.trimEnd().length
    if (run.trim() !== '') {
      const [open, close] = wrap(run.trim())
      changes.push({ from: start + lead, to: start + lead, text: open })
      changes.push({ from: stop - trail, to: stop - trail, text: close })
    }
    if (line.end >= to) {
      break
    }
  }
  // The selection keeps to the text inside the markers, so the same command unwraps it.
  const before = changes.filter((change) => change.from < to)
  return edit(changes, mapOffset(changes, from), mapOffset(before, to))
}

function codeEdit(text: string, from: number, to: number): MarkdownTextEdit {
  const selected = text.slice(from, to)
  if (text[from - 1] === '`' && text[to] === '`' && !selected.includes('`')) {
    const changes = [
      { from: from - 1, to: from, text: '' },
      { from: to, to: to + 1, text: '' }
    ]
    return edit(changes, from - 1, to - 1)
  }
  if (from === to) {
    return edit([{ from, to, text: '``' }], from + 1, from + 1)
  }
  return wrapLines(text, from, to, (run) => {
    // A fence longer than any backtick run inside keeps the run as code; spaces pad edge ticks.
    const longest = Math.max(0, ...(run.match(/`+/g) ?? []).map((ticks) => ticks.length))
    const fence = '`'.repeat(longest + 1)
    const pad = run.startsWith('`') || run.endsWith('`') ? ' ' : ''
    return [fence + pad, pad + fence]
  })
}

const URL_LIKE = /^(?:[a-z][a-z0-9+.-]*:\/\/|mailto:|www\.)\S+$/i

function linkEdit(text: string, from: number, to: number): MarkdownTextEdit {
  const after = /^\]\(([^()\s]*)\)/.exec(text.slice(to))
  if (from < to && text[from - 1] === '[' && after) {
    const changes = [
      { from: from - 1, to: from, text: '' },
      { from: to, to: to + after[0].length, text: '' }
    ]
    return edit(changes, from - 1, to - 1)
  }
  const selected = text.slice(from, to)
  if (selected.includes('\n')) {
    return edit([], from, to)
  }
  if (URL_LIKE.test(selected.trim())) {
    // A selected address becomes the target; the caret waits where its text goes.
    return edit([{ from, to, text: `[](${selected.trim()})` }], from + 1, from + 1)
  }
  if (from === to) {
    return edit([{ from, to, text: '[]()' }], from + 1, from + 1)
  }
  const target = from + selected.length + 3
  return edit([{ from, to, text: `[${selected}]()` }], target, target)
}

/** The lines the selection touches; a selection ending at a line's start leaves that line out. */
function selectedLines(text: string, from: number, to: number): Line[] {
  const stop = to > from && lineAt(text, to).start === to ? to - 1 : to
  const lines: Line[] = []
  for (let line = lineAt(text, from); ; line = lineAt(text, line.end + 1)) {
    lines.push(line)
    if (line.end >= stop) {
      return lines
    }
  }
}

function lineEdit(
  text: string,
  from: number,
  to: number,
  format: MarkdownLineFormat
): MarkdownTextEdit {
  const lines = selectedLines(text, from, to)
  const written = lines.filter((line) => line.text.trim() !== '')
  const target = written.length > 0 ? written : lines
  const prefix = LINE_PREFIX[format]
  const remove = target.every((line) => prefix.test(line.text.trimStart()))
  const changes: MarkdownTextChange[] = []
  target.forEach((line, ordinal) => {
    const indent = line.text.length - line.text.trimStart().length
    const at = line.start + indent
    const body = line.text.slice(indent)
    // A list item changing kind swaps its marker instead of nesting a second one.
    const current = (remove ? prefix : format.endsWith('List') ? LIST_PREFIX : prefix).exec(body)
    const replaced = current?.[0].length ?? 0
    const insert = remove
      ? ''
      : format === 'heading'
        ? '# '
        : format === 'quote'
          ? '> '
          : format === 'bulletList'
            ? '- '
            : `${ordinal + 1}. `
    if (replaced > 0 || insert !== '') {
      changes.push({ from: at, to: at + replaced, text: insert })
    }
  })
  return edit(changes, mapOffset(changes, from), mapOffset(changes, to))
}

function codeBlockEdit(text: string, from: number, to: number): MarkdownTextEdit {
  const lines = selectedLines(text, from, to)
  const first = lines[0]
  const last = lines.at(-1)!
  if (from === to && first.text.trim() === '') {
    const changes = [{ from: first.start, to: first.end, text: '```\n\n```' }]
    return edit(changes, first.start + 4, first.start + 4)
  }
  const changes = [
    { from: first.start, to: first.start, text: '```\n' },
    { from: last.end, to: last.end, text: '\n```' }
  ]
  return edit(changes, mapOffset(changes, from), mapOffset(changes.slice(0, 1), to))
}
