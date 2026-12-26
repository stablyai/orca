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

/** Whether a nested fence holds code that maskMarkdownCodeTags leaves visible. */
export function hasUnmaskedNestedFence(content: string): boolean {
  if (!/`{3}|~{3}/.test(content)) {
    return false
  }
  const scanner = createMarkdownCodeSpanScanner(content)
  const isInsideFence = createMarkdownFenceRangeCursor(getMarkdownFenceRanges(content))
  let maskedEnd = 0
  for (const match of content.matchAll(NESTED_FENCE)) {
    const runStart = match.index + match[0].length - match[1].length
    if (runStart < maskedEnd || isInsideFence(runStart)) {
      continue
    }
    const spanEnd = match[1].startsWith('`') ? scanner.findSpanEnd(runStart) : null
    if (spanEnd === null) {
      return true
    }
    maskedEnd = spanEnd
  }
  return false
}
