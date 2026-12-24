import {
  createMarkdownCodeSpanScanner,
  skipMarkdownBacktickRun
} from '../markdown/markdown-code-span-scanner'
import {
  createMarkdownFenceRangeCursor,
  forEachMarkdownLine,
  getMarkdownFenceRanges
} from '../markdown/markdown-fence-scanner'
import { createMarkdownIndentedCodeCursor } from '../markdown/markdown-indented-code-cursor'

/**
 * Code that the mention prose regex does not blank: inline spans opened by two or more backticks,
 * which may hold single backticks, and indented code blocks. Blanked in place so every offset stays
 * put, following the Markdown renderer's pairing of backticks and its list-owned indented lines.
 */
export function blankUnrenderedCode(text: string): string {
  if (!text.includes('`') && !/^[ \t]/m.test(text)) {
    return text
  }
  const fences = getMarkdownFenceRanges(text)
  const inFence = createMarkdownFenceRangeCursor(fences)
  const inIndentedCode = createMarkdownIndentedCodeCursor(text, fences)
  const spans = createMarkdownCodeSpanScanner(text)
  const characters = text.split('')
  const clear = (start: number, end: number): void => {
    for (let index = start; index < end; index += 1) {
      if (characters[index] !== '\n' && characters[index] !== '\r') {
        characters[index] = ' '
      }
    }
  }
  for (let tick = text.indexOf('`'); tick !== -1;) {
    const runEnd = skipMarkdownBacktickRun(text, tick)
    const spanEnd = runEnd - tick >= 2 ? spans.findSpanEnd(tick) : null
    if (spanEnd !== null) {
      clear(tick, spanEnd)
      tick = text.indexOf('`', spanEnd)
    } else {
      tick = text.indexOf('`', runEnd)
    }
  }
  forEachMarkdownLine(text, (lineStart, lineEnd) => {
    if (inFence(lineStart) || inIndentedCode(lineStart)) {
      clear(lineStart, lineEnd)
    }
  })
  return characters.join('')
}
