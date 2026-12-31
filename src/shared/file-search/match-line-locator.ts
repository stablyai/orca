import { ownRetainedString } from '../text/own-retained-string'

type MatchLine = {
  lineContent: string
  lineNumber: number
  matchStart: number
  matchLength: number
}

/** Match length on its first line, without the line break (LF or CRLF) when the match crosses it. */
function visibleLength(line: string, start: number, end: number): number {
  if (end <= line.length) {
    return end - start
  }
  return Math.max(0, line.length - (line.endsWith('\r') ? 1 : 0) - start)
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
      matchLength: visibleLength(text, start, end)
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
    return {
      lineContent,
      lineNumber,
      matchStart: start - lineStart,
      matchLength: visibleLength(lineContent, start - lineStart, end - lineStart)
    }
  }
}
