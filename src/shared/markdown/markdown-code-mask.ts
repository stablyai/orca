import {
  createMarkdownCodeSpanScanner,
  skipMarkdownBacktickRun
} from './markdown-code-span-scanner'
import { getMarkdownFenceRanges } from './markdown-fence-scanner'

/** Blanks each `<` inside fenced and inline code, keeping offsets, so tag scans see only real tags. */
export function maskMarkdownCodeTags(content: string): string {
  if (!content.includes('<') || !/`|~~~/.test(content)) {
    return content
  }
  const scanner = createMarkdownCodeSpanScanner(content)
  const fences = getMarkdownFenceRanges(content)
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
