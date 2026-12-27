import { BRACKETED_PASTE_END, BRACKETED_PASTE_START } from './terminal-bracketed-paste-text'
import { flattenRetainedSlice } from '../../text/flatten-retained-slice'
import { getUtf8ByteLengthForCodePoint, readUtf8CodePointAt } from '../../text/utf8-byte-limits'

const TERMINAL_PASTE_ESCAPE_CODE_POINT = 0x1b
const INERT_ESCAPE_BYTES = getUtf8ByteLengthForCodePoint(0x241b)
const TERMINAL_PASTE_INERT_ESCAPE = '\u241b'
const LINE_FEED_CODE_POINT = 0x0a
const CARRIAGE_RETURN_CODE_POINT = 0x0d

// V8 copies slices shorter than 13 code units, narrowing Latin-1 runs even in a two-byte paste.
function appendRun(chunk: string, text: string, start: number, end: number): string {
  while (start + 12 < end) {
    chunk += text.slice(start, start + 12)
    start += 12
  }
  return chunk + text.slice(start, end)
}

type PastePlan = {
  payload: { plainText: string }
  maxChunkBytes?: number
  bracketed: boolean
  newlinePolicy: 'terminal-cr' | 'preserve' | 'windows-input-record'
  windowsInputRecordNewline?: 'alt-enter' | 'csi-u'
}

// Yield directly so a suspended outer generator doesn't keep the last delivered chunk alive.
export function* iterateTerminalPasteChunks(
  plan: PastePlan,
  defaultChunkBytes: number
): Generator<string> {
  const maxBytes = Math.max(
    plan.windowsInputRecordNewline === 'csi-u' ? 8 : 4,
    plan.maxChunkBytes ?? defaultChunkBytes
  )
  if (plan.bracketed) {
    yield BRACKETED_PASTE_START
  }
  const text = plan.payload.plainText
  const sanitizeEscapes = plan.bracketed || plan.newlinePolicy === 'windows-input-record'
  const newline =
    plan.newlinePolicy === 'windows-input-record'
      ? plan.windowsInputRecordNewline === 'csi-u'
        ? '\x1b[13;2u'
        : '\x1b\r'
      : plan.newlinePolicy === 'preserve'
        ? null
        : '\r'
  let chunk = ''
  let chunkBytes = 0
  let runStart = 0
  for (let index = 0; index < text.length; index += 1) {
    const codePoint = readUtf8CodePointAt(text, index)
    const isLineEnding =
      newline !== null &&
      (codePoint === LINE_FEED_CODE_POINT || codePoint === CARRIAGE_RETURN_CODE_POINT)
    const replacement = isLineEnding
      ? newline
      : sanitizeEscapes && codePoint === TERMINAL_PASTE_ESCAPE_CODE_POINT
        ? TERMINAL_PASTE_INERT_ESCAPE
        : null
    const nextBytes = isLineEnding
      ? newline.length
      : replacement
        ? INERT_ESCAPE_BYTES
        : getUtf8ByteLengthForCodePoint(codePoint)
    if (chunkBytes + nextBytes > maxBytes && chunkBytes > 0) {
      const output = flattenRetainedSlice(appendRun(chunk, text, runStart, index))
      chunk = ''
      chunkBytes = 0
      runStart = index
      yield output
    }
    chunkBytes += nextBytes
    if (replacement !== null) {
      if (runStart + 1 === index) {
        chunk += text[runStart]
      } else if (runStart !== index) {
        chunk = appendRun(chunk, text, runStart, index)
      }
      // Group repeated controls within the byte limit, keeping a trailing CRLF atomic.
      const first = index
      let next = text.charCodeAt(index + 1)
      while (next === codePoint && chunkBytes + nextBytes <= maxBytes) {
        chunkBytes += nextBytes
        index += 1
        next = text.charCodeAt(index + 1)
      }
      chunk += first === index ? replacement : replacement.repeat(index - first + 1)
      if (codePoint === CARRIAGE_RETURN_CODE_POINT && next === LINE_FEED_CODE_POINT) {
        index += 1
      }
      runStart = index + 1
    } else if (codePoint > 0xffff) {
      index += 1
    }
  }
  if (chunkBytes) {
    const output = flattenRetainedSlice(appendRun(chunk, text, runStart, text.length))
    chunk = ''
    yield output
  }
  if (plan.bracketed) {
    yield BRACKETED_PASTE_END
  }
}
