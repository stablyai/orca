import {
  createMarkdownCodeSpanScanner,
  skipMarkdownBacktickRun
} from './markdown-code-span-scanner'
import { createMarkdownFenceRangeCursor, getMarkdownFenceRanges } from './markdown-fence-scanner'

/** Blanks each `<` inside fenced and inline code, keeping offsets, so tag scans see only real tags. */
export function maskMarkdownCodeTags(content: string, inlineOnly = false): string {
  if (!content.includes('<') || !/`|~~~/.test(content)) {
    return content
  }
  const scanner = createMarkdownCodeSpanScanner(content)
  const fences = inlineOnly ? [] : getMarkdownFenceRanges(content)
  const parts: string[] = []
  let copied = 0
  const maskRange = (start: number, end: number): void => {
    parts.push(content.slice(copied, start), content.slice(start, end).replaceAll('<', ' '))
    copied = end
  }
  const maskSpans = (start: number, end: number): void => {
    let index = content.indexOf('`', start)
    while (index !== -1 && index < end) {
      const spanEnd = scanner.findSpanEnd(index)
      if (spanEnd !== null) {
        maskRange(index, spanEnd)
      }
      index = content.indexOf('`', spanEnd ?? skipMarkdownBacktickRun(content, index))
    }
  }
  let proseStart = 0
  for (const [fenceStart, fenceEnd] of fences) {
    maskSpans(proseStart, fenceStart)
    maskRange(fenceStart, fenceEnd)
    proseStart = fenceEnd
  }
  maskSpans(proseStart, content.length)
  parts.push(content.slice(copied))
  return parts.join('')
}

// Fences that getMarkdownFenceRanges does not see: after a quote or list marker, or indented past three spaces.
const NESTED_FENCE = /^(?:[ \t]*(?:>|[*+-][ \t]|\d{1,9}[.)][ \t]))*[ \t]*(`{3,}|~{3,})/gm

const FENCE_CLOSE = /^[ \t>]*(`{3,}|~{3,})[ \t]*$/gm

function findNestedFenceEnd(content: string, opening: string, run: string, from: number): number {
  const quoteDepth = opening.split('>').length
  FENCE_CLOSE.lastIndex = from
  for (;;) {
    const closing = FENCE_CLOSE.exec(content)
    if (!closing) {
      return content.length
    }
    if (closing[1].startsWith(run) && closing[0].split('>').length === quoteDepth) {
      return closing.index + closing[0].length
    }
  }
}

/** Whether `tag` occurs in a nested fence, whose code maskMarkdownCodeTags leaves visible. */
export function hasTagInNestedFence(content: string, tag: RegExp): boolean {
  if (!/`{3}|~{3}/.test(content)) {
    return false
  }
  const scanner = createMarkdownCodeSpanScanner(content)
  const isInsideFence = createMarkdownFenceRangeCursor(getMarkdownFenceRanges(content))
  let checkedEnd = 0
  for (const match of content.matchAll(NESTED_FENCE)) {
    const runEnd = match.index + match[0].length
    const runStart = runEnd - match[1].length
    if (runStart < checkedEnd || isInsideFence(runStart)) {
      continue
    }
    const spanEnd = match[1].startsWith('`') ? scanner.findSpanEnd(runStart) : null
    checkedEnd = spanEnd ?? findNestedFenceEnd(content, match[0], match[1], runEnd)
    if (spanEnd === null && content.slice(runEnd, checkedEnd).search(tag) !== -1) {
      return true
    }
  }
  return false
}
