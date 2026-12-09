import { lineAt, mapOffset, type MarkdownTextChange } from './native-chat-markdown-lines'
import { codeBlockEdit, selectedLines } from './native-chat-markdown-code-block-edit'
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
    const unwrapped = unwrapLines(text, from, to, mark)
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
    if (!markAt(text, from - size, mark) || !markAt(text, to, mark)) {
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

function ticksBefore(text: string, at: number, stop = 0): number {
  let count = 0
  while (at - count > stop && text[at - count - 1] === '`') {
    count++
  }
  return count
}

function ticksAfter(text: string, at: number, stop = text.length): number {
  let count = 0
  while (at + count < stop && text[at + count] === '`') {
    count++
  }
  return count
}

/** Removes equal backtick fences around the selection, padded or not, as codeEdit writes them. */
function unwrapCode(text: string, from: number, to: number): MarkdownTextEdit | null {
  // One span first, since a code span may cross a line break; then the per-line spans codeEdit writes.
  const multiline = text.slice(from, to).includes('\n')
  return unwrapCodeSpan(text, from, to) ?? (multiline ? unwrapCodeLines(text, from, to) : null)
}

function unwrapCodeSpan(text: string, from: number, to: number): MarkdownTextEdit | null {
  for (const pad of [0, 1]) {
    if (pad === 1 && (text[from - 1] !== ' ' || text[to] !== ' ')) {
      continue
    }
    const open = ticksBefore(text, from - pad)
    const close = ticksAfter(text, to + pad)
    const inner = text.slice(from, to).match(/`+/g) ?? []
    // A run as long as the fence inside would have closed it, so these ticks are not one span.
    if (open > 0 && open === close && !inner.some((ticks) => ticks.length === open)) {
      const size = open + pad
      const changes = [
        { from: from - size, to: from, text: '' },
        { from: to, to: to + size, text: '' }
      ]
      return edit(changes, from - size, to - size)
    }
  }
  return null
}

/** Removes the span codeEdit wrote on each selected line, or nothing unless every line has one. */
function unwrapCodeLines(text: string, from: number, to: number): MarkdownTextEdit | null {
  const changes: MarkdownTextChange[] = []
  for (const line of selectedLines(text, from, to)) {
    const start = Math.max(line.start, from)
    const stop = Math.min(line.end, to)
    // The first and last lines' fences sit outside the selection, just past its ends.
    const padBefore = text[start - 1] === ' ' && text[start - 2] === '`' ? 1 : 0
    const padAfter = text[stop] === ' ' && text[stop + 1] === '`' ? 1 : 0
    const a = start - padBefore - ticksBefore(text, start - padBefore, line.start)
    const b = stop + padAfter + ticksAfter(text, stop + padAfter, line.end)
    const run = text.slice(a, b)
    const lead = run.length - run.trimStart().length
    const body = run.trim()
    if (body !== '') {
      const span = codeSpan(body)
      if (!span) {
        return null
      }
      const at = a + lead
      changes.push({ from: at, to: at + span.open, text: '' })
      changes.push({ from: at + body.length - span.close, to: at + body.length, text: '' })
    }
  }
  return changes.length > 0 ? edit(changes, mapOffset(changes, from), mapOffset(changes, to)) : null
}

/** The fence lengths, padding included, of a code span that covers all of `body`. */
function codeSpan(body: string): { open: number; close: number } | null {
  const ticks = ticksAfter(body, 0)
  if (ticks === 0 || body.length < ticks * 2 || ticksBefore(body, body.length) !== ticks) {
    return null
  }
  const inner = body.slice(ticks, body.length - ticks)
  const padded = inner.length >= 2 && inner.startsWith(' ') && inner.endsWith(' ')
  const pad = padded && /^ `|` $/.test(inner) ? 1 : 0
  if ((inner.match(/`+/g) ?? []).some((run) => run.length === ticks)) {
    return null
  }
  return { open: ticks + pad, close: ticks + pad }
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
  // Brackets go around the label rather than replacing it, so a selected pill stays a pill.
  const changes = [
    { from, to: from, text: '[' },
    { from: to, to, text: ']()' }
  ]
  return edit(changes, to + 3, to + 3)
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
