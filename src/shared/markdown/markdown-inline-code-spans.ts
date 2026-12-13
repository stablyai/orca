import { createRawMarkdownCodeSpanScanner } from './markdown-code-span-runs'
import { skipMarkdownBacktickRun } from './markdown-code-span-scanner'

/** Replaces code spans delimited by equal-length backtick runs; unmatched runs stay literal. */
export function replaceInlineCodeSpans(raw: string, onCodeSpan: (code: string) => string): string {
  if (!raw.includes('`')) {
    return raw
  }
  const codeSpans = createRawMarkdownCodeSpanScanner(raw)
  const parts: string[] = []
  let textPos = 0
  for (let i = raw.indexOf('`'); i !== -1; i = raw.indexOf('`', i)) {
    const openEnd = skipMarkdownBacktickRun(raw, i)
    const spanEnd = codeSpans.findSpanEnd(i)
    if (spanEnd === null) {
      i = openEnd
      continue
    }
    let code = raw.slice(openEnd, spanEnd - (openEnd - i))
    // §6.1: one space of padding on both sides is stripped unless the span is only spaces.
    if (code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code)) {
      code = code.slice(1, -1)
    }
    parts.push(raw.slice(textPos, i), onCodeSpan(code))
    textPos = spanEnd
    i = spanEnd
  }
  parts.push(raw.slice(textPos))
  return parts.join('')
}
