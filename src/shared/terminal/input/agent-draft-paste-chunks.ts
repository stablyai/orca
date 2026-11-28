import { getUtf8ByteLengthForCodePoint, readUtf8CodePointAt } from '../../text/utf8-byte-limits'
import {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START,
  normalizeTerminalPasteLineEndings
} from './terminal-bracketed-paste-text'

/** A draft pasted into an agent: framed, ESC neutralised, CR line endings, written in chunks. */
export const AGENT_DRAFT_PASTE_CHUNK_MAX_BYTES = 16 * 1024
export const AGENT_DRAFT_PASTE_MAX_BYTES = 16 * 1024 * 1024
export const AGENT_DRAFT_PASTE_ESCAPE_CODE_POINT = 0x1b
export const AGENT_DRAFT_PASTE_INERT_ESCAPE_CODE_POINT = 0x241b
const AGENT_DRAFT_PASTE_INERT_ESCAPE = '\u241b'

export function* iterateAgentDraftPasteContentChunks(
  content: string,
  maxChunkBytes = AGENT_DRAFT_PASTE_CHUNK_MAX_BYTES
): Generator<string> {
  const safeMaxChunkBytes = Math.max(4, maxChunkBytes)
  yield BRACKETED_PASTE_START
  // Normalize before chunking so split CRLF cannot leak an LF to Windows ConPTY.
  const terminalContent = normalizeTerminalPasteLineEndings(content)
  let chunk = ''
  let chunkBytes = 0

  for (let index = 0; index < terminalContent.length; index += 1) {
    const codePoint = readUtf8CodePointAt(terminalContent, index)
    const codeUnitLength = codePoint > 0xffff ? 2 : 1
    const sanitizedEscape = codePoint === AGENT_DRAFT_PASTE_ESCAPE_CODE_POINT
    const sanitized = sanitizedEscape
      ? AGENT_DRAFT_PASTE_INERT_ESCAPE
      : terminalContent.slice(index, index + codeUnitLength)
    const characterBytes = getUtf8ByteLengthForCodePoint(
      sanitizedEscape ? AGENT_DRAFT_PASTE_INERT_ESCAPE_CODE_POINT : codePoint
    )
    if (chunk && chunkBytes + characterBytes > safeMaxChunkBytes) {
      yield chunk
      chunk = sanitized
      chunkBytes = characterBytes
      continue
    }
    chunk += sanitized
    chunkBytes += characterBytes
    if (codeUnitLength === 2) {
      index += 1
    }
  }

  if (chunk) {
    yield chunk
  }
  yield BRACKETED_PASTE_END
}
