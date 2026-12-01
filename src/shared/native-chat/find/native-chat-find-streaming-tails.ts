import { BLOCK_PREFIX_OR_SETEXT } from './native-chat-find-inline-chunks'
import { isPurePlainParagraph } from './native-chat-find-markdown-chunks'
import { trimAsciiSpaces, trimTrailingAsciiSpaces } from './native-chat-find-match-counter'
import { isNativeChatFindTable, parseSingleMarkdownChunk } from './native-chat-find-text'

const OPEN_INLINE = /[*_]+|`+|\[|<(?:[a-z][^<>]*>)?/i
/** Score the literal projection once, then rewind if an append can change the opener's meaning. */
export function readUnclosedFindInline(raw: string, backtickThreshold: number) {
  const open = OPEN_INLINE.exec(raw)
  const marker = open?.[0][0]
  if (!open || raw.length < (marker === '`' ? backtickThreshold : 4096)) {
    return null
  }
  const body = trimAsciiSpaces(raw.slice(open.index + open[0].length))
  if (
    !body ||
    (open[0] !== '<' && !isPurePlainParagraph(body)) ||
    !isPurePlainParagraph(raw.slice(0, open.index))
  ) {
    return null
  }
  const { segments } = parseSingleMarkdownChunk(raw)
  if (segments.length !== 1 || !trimTrailingAsciiSpaces(segments[0]!).endsWith(body)) {
    return null
  }
  const rewindOn = marker === '<' ? '<>&\n' : marker === '[' ? ']\n' : open[0]
  return {
    text: trimTrailingAsciiSpaces(segments[0]!) + raw.slice(trimTrailingAsciiSpaces(raw).length),
    rewindOn
  }
}

export function readFindTableHeader(raw: string): string | null {
  const first = raw.indexOf('\n')
  const end = raw.indexOf('\n', first + 1)
  if (first === -1 || end === -1 || !raw.slice(first, end).includes('-')) {
    return null
  }
  const header = raw.slice(0, end)
  return isNativeChatFindTable(header) ? header : null
}

export function readFindTableTail(
  raw: string,
  atRowStart: boolean,
  commitCell: (cell: string) => void
) {
  let start = 0
  // An escape consumes both characters, including an escaped pipe.
  for (const boundary of raw.matchAll(/\\.|[|\n]/g)) {
    const at = boundary.index
    const marker = boundary[0]
    if (atRowStart) {
      const newline = marker === '\n' ? at : raw.indexOf('\n', at)
      const firstLine = raw.slice(start, newline === -1 ? undefined : newline)
      if (!firstLine.trim() || BLOCK_PREFIX_OR_SETEXT.test(firstLine)) {
        return { tail: raw.slice(start).replace(/^\n+/, ''), table: false, atRowStart: false }
      }
      atRowStart = false
      if (marker === '|' && !raw.slice(start, at).trim()) {
        start = at + 1
        continue
      }
    }
    if (marker === '|' || marker === '\n') {
      commitCell(raw.slice(start, at))
      start = at + 1
      atRowStart = marker === '\n'
    }
  }
  const tail = raw.slice(start)
  return { tail, table: !atRowStart || !BLOCK_PREFIX_OR_SETEXT.test(tail), atRowStart }
}
