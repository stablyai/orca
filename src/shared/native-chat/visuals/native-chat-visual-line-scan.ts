import { NATIVE_CHAT_VISUAL_DIRECTIVE_MAX_LINE_LENGTH } from './native-chat-visual-directive'

const HTML_ACROSS_BLANKS = /^<(?:!|\?|(?:pre|script|style|textarea)(?:[ \t>]|$))/i
const LIST_MARKER = /^(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/

/** Collect a proven prefix. The exact parser owns everything from the returned checkpoint. */
export function scanNativeChatDirectiveLines<T>(
  text: string,
  parseLine: (source: string) => T | null,
  lines: Map<number, T>,
  limit: number
): { fallbackOffset: number; fallbackLine: number } | undefined {
  let checkpointOffset = 0
  let checkpointLine = 1
  let fenceChar: 0 | 96 | 126 = 0
  let fenceLength = 0
  let possibleList = false
  let possibleHtml = false
  let uncertain = false
  let afterBlank = false
  let previousIndented = false

  let next = 0
  for (let lineNumber = 1; next < text.length; lineNumber++) {
    const lineStart = next
    let end = lineStart
    while (end < text.length && text.charCodeAt(end) !== 10 && text.charCodeAt(end) !== 13) {
      end++
    }
    next = end + (text[end] === '\r' && text[end + 1] === '\n' ? 2 : 1)
    const start = lineStart === 0 && text[0] === '\uFEFF' ? 1 : lineStart
    let first = start
    while (text[first] === ' ') {
      first++
    }
    const indent = first - start
    const indented = indent >= 4 || text[first] === '\t'
    const line = text.slice(first, end)
    const char = line.charCodeAt(0)
    const marker = !indented && (char === 96 || char === 126) ? char : 0
    let run = 0
    if (marker) {
      while (line.charCodeAt(run) === marker) {
        run++
      }
    }
    if (fenceChar) {
      if (marker === fenceChar && run >= fenceLength && /^[ \t]*$/.test(line.slice(run))) {
        fenceChar = 0
        possibleList = false
        possibleHtml = false
        afterBlank = false
        checkpointOffset = next
        checkpointLine = lineNumber + 1
      }
      continue
    }

    if (/^[ \t]*$/.test(line)) {
      afterBlank = true
      if (!uncertain) {
        possibleHtml = false
      }
      continue
    }
    // After a blank, even the narrowest list needs two columns to continue its item.
    if (!uncertain && afterBlank && !indented && indent <= 1) {
      possibleList = false
      possibleHtml = false
      // Indented code can span blanks and still prevent an empty or non-1 list from opening.
      if (!previousIndented) {
        checkpointOffset = lineStart
        checkpointLine = lineNumber
      }
    }
    afterBlank = false
    previousIndented = indented
    if (indented) {
      continue
    }

    const ambiguous = uncertain || possibleHtml || (possibleList && indent >= 2)
    if (line[0] === ':') {
      if (line.length > NATIVE_CHAT_VISUAL_DIRECTIVE_MAX_LINE_LENGTH) {
        continue
      }
      const directive = parseLine(line.replaceAll('\0', '\uFFFD'))
      if (directive === null) {
        continue
      }
      // The tokenizer checks the limit before discarding a tab's virtual padding.
      if (
        ambiguous ||
        (line.length === NATIVE_CHAT_VISUAL_DIRECTIVE_MAX_LINE_LENGTH && line.includes('\t'))
      ) {
        return { fallbackOffset: checkpointOffset, fallbackLine: checkpointLine }
      }
      lines.set(lineNumber, directive)
      possibleList = false
      checkpointOffset = next
      checkpointLine = lineNumber + 1
      if (lines.size === limit) {
        break
      }
    } else if (uncertain) {
      continue
    } else if (line[0] === '<') {
      if (HTML_ACROSS_BLANKS.test(line)) {
        uncertain = true
      } else {
        possibleHtml = true
      }
    } else if (line.startsWith('$$') || line.startsWith('\\[')) {
      uncertain = true
    } else if (run >= 3 && (marker === 126 || !line.includes('`', run))) {
      if (ambiguous) {
        uncertain = true
      } else {
        fenceChar = marker
        fenceLength = run
        possibleList = false
      }
    } else if (LIST_MARKER.test(line)) {
      possibleList = true
    }
  }
  return undefined
}
