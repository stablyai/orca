import { escapedAt } from './markdown-reference-bounds'

export type CodeRange = readonly [start: number, end: number]

function findInlineCodeSpans(text: string, from: number, to: number): CodeRange[] {
  const runs: { start: number; len: number; escaped: boolean }[] = []
  const byLen = new Map<number, number[]>()
  for (let pos = from; pos < to;) {
    if (text[pos] === '`') {
      const start = pos
      while (pos < to && text[pos] === '`') {
        pos++
      }
      const len = pos - start
      const runIndex = runs.length
      runs.push({ start, len, escaped: escapedAt(text, start) })
      const list = byLen.get(len)
      if (list) {
        list.push(runIndex)
      } else {
        byLen.set(len, [runIndex])
      }
      continue
    }
    pos++
  }

  const spans: CodeRange[] = []
  const cursors = new Map<number, number>()
  for (let r = 0; r < runs.length; r++) {
    const run = runs[r]!
    // An escaped backtick in prose cannot open a span, though it still closes an open one.
    const openLen = run.escaped ? run.len - 1 : run.len
    if (openLen <= 0) {
      continue
    }
    const list = byLen.get(openLen)
    if (!list) {
      continue
    }
    let cursor = cursors.get(openLen) ?? 0
    while (cursor < list.length && list[cursor]! <= r) {
      cursor++
    }
    cursors.set(openLen, cursor)
    if (cursor < list.length) {
      const closeIdx = list[cursor]!
      const close = runs[closeIdx]!
      spans.push([run.escaped ? run.start + 1 : run.start, close.start + close.len])
      r = closeIdx
    }
  }
  return spans
}

const PARAGRAPH_BREAK = /\r?\n[ \t]*\r?\n/g

function pushParagraphCodeSpans(text: string, from: number, to: number, out: CodeRange[]): void {
  const segment = text.slice(from, to)
  let start = 0
  for (const match of segment.matchAll(PARAGRAPH_BREAK)) {
    const end = match.index
    if (end > start) {
      out.push(...findInlineCodeSpans(text, from + start, from + end))
    }
    start = end + match[0].length
  }
  if (start < segment.length) {
    out.push(...findInlineCodeSpans(text, from + start, to))
  }
}

/** Non-overlapping ranges of fenced code blocks and inline backtick spans, in linear time. */
export function findCodeRanges(text: string): CodeRange[] {
  if (!text.includes('`') && !text.includes('~')) {
    return []
  }
  const fences: CodeRange[] = []
  let index = 0
  while (index < text.length) {
    const lineStart = index
    let lineEnd = text.indexOf('\n', lineStart)
    if (lineEnd === -1) {
      lineEnd = text.length
    }
    let pos = lineStart
    while (pos < lineEnd && pos - lineStart < 3 && text[pos] === ' ') {
      pos++
    }
    const marker = text[pos]
    if (marker === '`' || marker === '~') {
      let run = pos
      while (run < lineEnd && text[run] === marker) {
        run++
      }
      const len = run - pos
      const info = text.slice(run, lineEnd)
      if (len >= 3 && (marker === '~' || !info.includes('`'))) {
        let scan = lineEnd < text.length ? lineEnd + 1 : text.length
        let closeEnd = text.length
        while (scan < text.length) {
          let nextEnd = text.indexOf('\n', scan)
          if (nextEnd === -1) {
            nextEnd = text.length
          }
          let closePos = scan
          while (closePos < nextEnd && closePos - scan < 3 && text[closePos] === ' ') {
            closePos++
          }
          let closeRun = closePos
          while (closeRun < nextEnd && text[closeRun] === marker) {
            closeRun++
          }
          if (closeRun - closePos >= len && /^[ \t\r]*$/.test(text.slice(closeRun, nextEnd))) {
            closeEnd = nextEnd < text.length ? nextEnd + 1 : nextEnd
            break
          }
          scan = nextEnd < text.length ? nextEnd + 1 : text.length
        }
        fences.push([lineStart, closeEnd])
        index = closeEnd
        continue
      }
    }
    index = lineEnd < text.length ? lineEnd + 1 : text.length
  }

  // Pair inline backticks only within each paragraph between fenced blocks.
  const ranges: CodeRange[] = []
  let cursor = 0
  for (const fence of fences) {
    if (fence[0] > cursor) {
      pushParagraphCodeSpans(text, cursor, fence[0], ranges)
    }
    ranges.push(fence)
    cursor = fence[1]
  }
  if (cursor < text.length) {
    pushParagraphCodeSpans(text, cursor, text.length, ranges)
  }
  return ranges
}
