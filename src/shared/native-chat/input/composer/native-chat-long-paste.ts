import { measureUtf8ByteLength } from '../../../text/utf8-byte-limits'

export const NATIVE_CHAT_PASTED_TEXT_FILE_THRESHOLD = 4 * 1024
export const NATIVE_CHAT_PASTED_TEXT_LINE_THRESHOLD = 10

function exceedsLineThreshold(text: string, lineThreshold: number): boolean {
  let end = text.length
  // Ignore one trailing newline so copying N full lines still counts as N lines.
  if (end > 0 && text.charCodeAt(end - 1) === 10) {
    end -= end > 1 && text.charCodeAt(end - 2) === 13 ? 2 : 1
  } else if (end > 0 && text.charCodeAt(end - 1) === 13) {
    end -= 1
  }
  let lines = 1
  for (let index = 0; index < end; index += 1) {
    const code = text.charCodeAt(index)
    if (code === 10) {
      lines += 1
    } else if (code === 13) {
      lines += 1
      if (index + 1 < end && text.charCodeAt(index + 1) === 10) {
        index += 1
      }
    }
    if (lines >= lineThreshold) {
      return true
    }
  }
  return false
}

/** Pastes over 4 KiB or 10 lines become a "Pasted text" attachment; tighter inputs pass a smaller limit. */
export function isNativeChatLongPaste(
  text: string,
  threshold = NATIVE_CHAT_PASTED_TEXT_FILE_THRESHOLD
): boolean {
  if (text.length === 0) {
    return false
  }
  const maxBytes = Math.min(NATIVE_CHAT_PASTED_TEXT_FILE_THRESHOLD, threshold)
  if (maxBytes <= 0) {
    return true
  }
  return (
    text.length >= maxBytes ||
    exceedsLineThreshold(text, NATIVE_CHAT_PASTED_TEXT_LINE_THRESHOLD) ||
    measureUtf8ByteLength(text, { stopAfterBytes: maxBytes - 1 }).exceededLimit
  )
}
