export type MarkdownFenceRanges = readonly (readonly [number, number])[]

export type MarkdownFenceTracker = {
  readonly insideFence: boolean
  // Returns true when the line was consumed as a fence delimiter.
  consume: (line: string) => boolean
  consumeRange: (content: string, lineStart: number, lineEnd: number) => boolean
}

// Top-level fence delimiters may be indented by at most three spaces.
const FENCE_LINE = /[ ]{0,3}(`{3,}|~{3,})/y
export function hasClosingFenceSuffix(content: string, start: number, end: number): boolean {
  let sawWhitespace = false
  for (let index = start; index < end; index += 1) {
    const character = content.charCodeAt(index)
    if (character === 32) {
      sawWhitespace = true
      continue
    }
    if ((character === 126 || character === 96) && !sawWhitespace) {
      continue
    }
    return false
  }
  return true
}

export function hasBacktick(content: string, start: number, end: number): boolean {
  return content.slice(start, end).includes('`')
}

class MarkdownFenceTrackerImpl implements MarkdownFenceTracker {
  private marker = ''
  private length = 0
  insideFence = false

  consume(line: string): boolean {
    return this.consumeRange(line, 0, line.length)
  }

  consumeRange(content: string, lineStart: number, lineEnd: number): boolean {
    if (lineEnd - lineStart < 3) {
      return false
    }
    const first = content.charCodeAt(lineStart)
    if (first !== 32 && first !== 96 && first !== 126) {
      return false
    }
    FENCE_LINE.lastIndex = lineStart
    const match = FENCE_LINE.exec(content)
    if (!match || match.index !== lineStart || match[0].length > lineEnd - lineStart) {
      return false
    }
    const lineMarker = match[1][0]
    const lineLength = match[1].length
    const suffixStart = lineStart + match[0].length

    if (this.length > 0) {
      if (
        lineMarker === this.marker &&
        lineLength >= this.length &&
        hasClosingFenceSuffix(content, suffixStart, lineEnd)
      ) {
        this.marker = ''
        this.length = 0
        this.insideFence = false
      }
      return true
    }

    if (lineMarker === '`' && hasBacktick(content, suffixStart, lineEnd)) {
      return false
    }
    this.marker = lineMarker
    this.length = lineLength
    this.insideFence = true
    return true
  }
}

/** Tracks fenced blocks using the editor parser's closing rules. */
export function createMarkdownFenceTracker(): MarkdownFenceTracker {
  return new MarkdownFenceTrackerImpl()
}

// Native scan: these run over whole documents, so per-character JS is too costly.
const LINE_BREAK = /[\n\r]/g

/** Honor lone CR line breaks because marked normalizes CR and CRLF before parsing. */
export function findMarkdownLineEnd(content: string, start: number): number {
  LINE_BREAK.lastIndex = start
  return LINE_BREAK.exec(content)?.index ?? content.length
}

/** Start of the line following the terminator at `lineEnd`. */
export function skipMarkdownLineBreak(content: string, lineEnd: number): number {
  if (content.charCodeAt(lineEnd) === 13 && content.charCodeAt(lineEnd + 1) === 10) {
    return lineEnd + 2
  }
  return lineEnd < content.length ? lineEnd + 1 : lineEnd
}

export function forEachMarkdownLine(
  content: string,
  visit: (lineStart: number, lineEnd: number, nextLineStart: number) => void
): void {
  const hasCR = content.includes('\r')
  let lineStart = 0
  for (;;) {
    const next = hasCR ? findMarkdownLineEnd(content, lineStart) : content.indexOf('\n', lineStart)
    const lineEnd = next < 0 ? content.length : next
    const nextLineStart = skipMarkdownLineBreak(content, lineEnd)
    visit(lineStart, lineEnd, nextLineStart)
    if (lineEnd >= content.length) {
      return
    }
    lineStart = nextLineStart
  }
}

/** Offsets of every fenced code block, including its delimiter lines. */
export function getMarkdownFenceRanges(content: string): MarkdownFenceRanges {
  if (!content.includes('```') && !content.includes('~~~')) {
    return []
  }
  const ranges: [number, number][] = []
  const tracker = createMarkdownFenceTracker()
  let openStart = -1

  forEachMarkdownLine(content, (lineStart, lineEnd, nextLineStart) => {
    const wasInside = tracker.insideFence
    const isFenceLine = tracker.consumeRange(content, lineStart, lineEnd)
    if (!wasInside && isFenceLine) {
      openStart = lineStart
    } else if (wasInside && !tracker.insideFence) {
      ranges.push([openStart, nextLineStart])
      openStart = -1
    }
  })

  if (openStart !== -1) {
    ranges.push([openStart, content.length])
  }
  return ranges
}

export function isInsideMarkdownFenceRange(index: number, ranges: MarkdownFenceRanges): boolean {
  return ranges.some(([start, end]) => index >= start && index < end)
}

/** Same test for callers that probe non-decreasing offsets, in linear total time. */
export function createMarkdownFenceRangeCursor(
  ranges: MarkdownFenceRanges
): (index: number) => boolean {
  let cursor = 0
  return (index: number): boolean => {
    while (cursor < ranges.length && index >= ranges[cursor][1]) {
      cursor += 1
    }
    return cursor < ranges.length && index >= ranges[cursor][0]
  }
}
