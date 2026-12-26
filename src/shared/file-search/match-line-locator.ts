import { ownRetainedString } from '../text/own-retained-string'

type MatchLine = {
  lineContent: string
  lineNumber: number
  matchStart: number
  matchLength: number
}

/** Places each match on the line it starts on; a multi-line search reports adjacent matching lines as one record. */
export function createMatchLineLocator(
  text: string,
  firstLineNumber: number
): (start: number, end: number) => MatchLine {
  let lineEnd = text.indexOf('\n')
  if (lineEnd === -1) {
    return (start, end) => ({
      lineContent: text,
      lineNumber: firstLineNumber,
      matchStart: start,
      // The match can include the line break itself.
      matchLength: Math.min(end, text.length) - start
    })
  }
  let lineStart = 0
  let lineNumber = firstLineNumber
  let lineContent = ownRetainedString(text.slice(0, lineEnd))
  return (start, end) => {
    while (start > lineEnd) {
      lineStart = lineEnd + 1
      const next = text.indexOf('\n', lineStart)
      lineEnd = next === -1 ? text.length : next
      lineNumber++
      if (start <= lineEnd) {
        lineContent = ownRetainedString(text.slice(lineStart, lineEnd))
      }
      if (next === -1) {
        break
      }
    }
    const visibleEnd = lineContent.endsWith('\r') ? lineEnd - 1 : lineEnd
    return {
      lineContent,
      lineNumber,
      matchStart: start - lineStart,
      matchLength: Math.max(0, Math.min(end, visibleEnd) - start)
    }
  }
}
