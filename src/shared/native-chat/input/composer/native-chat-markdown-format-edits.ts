import { lineAt, mapOffset, type MarkdownTextChange } from './native-chat-markdown-lines'
import { codeBlockEdit, selectedLines } from './native-chat-markdown-code-block-edit'
import { linkEdit } from './native-chat-markdown-link-edit'
import { ticksAfter, unwrapCode } from './native-chat-markdown-code-span-edit'
import type { MarkdownTextEdit } from './native-chat-markdown-line-edits'

export type MarkdownInlineFormat = 'bold' | 'italic' | 'strike' | 'code'
export type MarkdownLineFormat = 'heading' | 'quote' | 'bulletList' | 'orderedList'
export type MarkdownFormat = MarkdownInlineFormat | MarkdownLineFormat | 'link' | 'codeBlock'

// Underscores keep italic apart from bold's asterisks; inside a word only an asterisk emphasizes.
const DELIMITERS: Record<Exclude<MarkdownInlineFormat, 'code'>, readonly string[]> = {
  bold: ['**'],
  italic: ['_', '*'],
  strike: ['~~']
}
const WORD_CHAR = /[\p{L}\p{N}]/u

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
      return inlineEdit(text, from, to, DELIMITERS[format])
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

function inlineEdit(
  text: string,
  from: number,
  to: number,
  marks: readonly string[]
): MarkdownTextEdit {
  for (const mark of marks) {
    const unwrapped = unwrapLines(text, from, to, mark) ?? unwrapSpan(text, from, to, mark)
    if (unwrapped) {
      return unwrapped
    }
  }
  const inWord = WORD_CHAR.test(text[from - 1] ?? '') || WORD_CHAR.test(text[to] ?? '')
  const mark = inWord ? marks.at(-1)! : marks[0]
  if (from === to) {
    return edit([{ from, to, text: mark + mark }], from + mark.length, from + mark.length)
  }
  return wrapLines(text, from, to, () => [mark, mark])
}

/** A lone `*` is italic; one next to another is part of bold. */
function markAt(text: string, at: number, mark: string): boolean {
  return (
    at >= 0 &&
    text.startsWith(mark, at) &&
    (mark !== '*' || (text[at - 1] !== '*' && text[at + 1] !== '*'))
  )
}

/** Removes the mark around each written line's text, just inside or outside the selection, as
 *  wrapLines leaves it; null unless every such line has both. */
function unwrapLines(
  text: string,
  from: number,
  to: number,
  mark: string
): MarkdownTextEdit | null {
  const size = mark.length
  if (from === to) {
    const emptyItalic =
      mark === '*' &&
      text.slice(from - 1, from + 1) === '**' &&
      text[from - 2] !== '*' &&
      text[from + 1] !== '*'
    if (!emptyItalic && (!markAt(text, from - size, mark) || !markAt(text, to, mark))) {
      return null
    }
    const changes = [
      { from: from - size, to: from, text: '' },
      { from: to, to: to + size, text: '' }
    ]
    return edit(changes, from - size, from - size)
  }
  const changes: MarkdownTextChange[] = []
  for (const [start, stop] of lineRuns(text, from, to)) {
    const open = markAt(text, start - size, mark)
      ? start - size
      : markAt(text, start, mark)
        ? start
        : -1
    const close = markAt(text, stop, mark)
      ? stop
      : markAt(text, stop - size, mark)
        ? stop - size
        : -1
    if (open === -1 || close < open + size) {
      return null
    }
    changes.push(
      { from: open, to: open + size, text: '' },
      { from: close, to: close + size, text: '' }
    )
  }
  return changes.length > 0 ? edit(changes, mapOffset(changes, from), mapOffset(changes, to)) : null
}

function unwrapSpan(text: string, from: number, to: number, mark: string): MarkdownTextEdit | null {
  const size = mark.length
  if (!text.slice(from, to).includes('\n')) {
    return null
  }
  const open = markAt(text, from - size, mark) ? from - size : markAt(text, from, mark) ? from : -1
  const close = markAt(text, to, mark) ? to : markAt(text, to - size, mark) ? to - size : -1
  if (open === -1 || close < open + size) {
    return null
  }
  for (let at = open + size; at < close; at++) {
    if (text[at] === '`') {
      const ticks = ticksAfter(text, at, close)
      const closing = text.indexOf('`'.repeat(ticks), at + ticks)
      if (
        closing !== -1 &&
        closing + ticks <= close &&
        ticksAfter(text, closing, close) === ticks
      ) {
        at = closing + ticks - 1
        continue
      }
      at += ticks - 1
    } else if (markAt(text, at, mark) && !intraword(text, at, mark)) {
      return null
    }
  }
  const changes = [
    { from: open, to: open + size, text: '' },
    { from: close, to: close + size, text: '' }
  ]
  return edit(changes, mapOffset(changes, from), mapOffset(changes, to))
}

function intraword(text: string, at: number, mark: string): boolean {
  return (
    mark.startsWith('_') &&
    WORD_CHAR.test(text[at - 1] ?? '') &&
    WORD_CHAR.test(text[at + mark.length] ?? '')
  )
}

/** Each selected line's text past its surrounding spaces, as offsets; blank lines are skipped. */
function lineRuns(text: string, from: number, to: number): [number, number][] {
  const runs: [number, number][] = []
  for (let line = lineAt(text, from); ; line = lineAt(text, line.end + 1)) {
    const start = Math.max(from, line.start)
    const stop = Math.min(to, line.end)
    const run = text.slice(start, stop)
    if (run.trim() !== '') {
      runs.push([
        start + run.length - run.trimStart().length,
        stop - run.length + run.trimEnd().length
      ])
    }
    if (line.end >= to) {
      return runs
    }
  }
}

/** Wraps each selected line's text, past its surrounding spaces, since a run cannot start with
 *  one and cannot cross a blank line. */
function wrapLines(
  text: string,
  from: number,
  to: number,
  wrap: (run: string) => [string, string]
): MarkdownTextEdit {
  const runs = lineRuns(text, from, to)
  if (runs.length === 0) {
    return edit([], from, to)
  }
  const changes = runs.flatMap(([start, stop]) => {
    const [open, close] = wrap(text.slice(start, stop))
    return [
      { from: start, to: start, text: open },
      { from: stop, to: stop, text: close }
    ]
  })
  // The selection keeps to the text inside the markers, so the same command unwraps it.
  const end = mapOffset(changes.slice(0, -1), runs.at(-1)![1])
  return edit(changes, mapOffset(changes, runs[0][0]), end)
}

function codeEdit(text: string, from: number, to: number): MarkdownTextEdit {
  const unwrapped = unwrapCode(text, from, to)
  if (unwrapped) {
    return unwrapped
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
