import { measureUtf8ByteLength } from '../../../text/utf8-byte-limits'

const NATIVE_CHAT_PASTED_TEXT_CARD_LINE_THRESHOLD = 12
const NATIVE_CHAT_PASTED_TEXT_CARD_BYTE_THRESHOLD = 2 * 1024

function effectiveEnd(text: string): number {
  if (text.endsWith('\r\n')) {
    return text.length - 2
  }
  if (text.endsWith('\n') || text.endsWith('\r')) {
    return text.length - 1
  }
  return text.length
}

/** Count logical lines in pasted text, ignoring a single trailing newline. */
export function countNativeChatPasteLines(text: string): number {
  if (text === '') {
    return 0
  }
  const end = effectiveEnd(text)
  let lines = 1
  for (let i = 0; i < end; i += 1) {
    const ch = text.charCodeAt(i)
    if (ch === 13) {
      lines += 1
      if (i + 1 < end && text.charCodeAt(i + 1) === 10) {
        i += 1
      }
    } else if (ch === 10) {
      lines += 1
    }
  }
  return lines
}

function exceedsLineThreshold(text: string, limit: number): boolean {
  const end = effectiveEnd(text)
  let lines = 1
  for (let i = 0; i < end; i += 1) {
    const ch = text.charCodeAt(i)
    if (ch === 13) {
      lines += 1
      if (lines >= limit) {
        return true
      }
      if (i + 1 < end && text.charCodeAt(i + 1) === 10) {
        i += 1
      }
    } else if (ch === 10) {
      lines += 1
      if (lines >= limit) {
        return true
      }
    }
  }
  return false
}

/** Medium-length pastes collapse into editable inline cards instead of flooding the composer. */
export function shouldCollapseNativeChatPasteToCard(text: string): boolean {
  if (text.trim() === '') {
    return false
  }
  return (
    measureUtf8ByteLength(text, { stopAfterBytes: NATIVE_CHAT_PASTED_TEXT_CARD_BYTE_THRESHOLD - 1 })
      .exceededLimit || exceedsLineThreshold(text, NATIVE_CHAT_PASTED_TEXT_CARD_LINE_THRESHOLD)
  )
}

/** First non-empty line for the card preview without splitting the whole paste. */
export function nativeChatPastedTextCardTitle(text: string): string {
  let start = 0
  const len = text.length
  while (start < len) {
    let end = start
    while (end < len) {
      const ch = text.charCodeAt(end)
      if (ch === 10 || ch === 13) {
        break
      }
      end += 1
    }
    const line = text.slice(start, end).trim()
    if (line !== '') {
      return line
    }
    start =
      end + 1 < len && text.charCodeAt(end) === 13 && text.charCodeAt(end + 1) === 10
        ? end + 2
        : end + 1
  }
  return ''
}
