// Antigravity models can write a whole incoming turn into their reply: a `user` line, the
// `<USER_REQUEST>` prompt and agy's `<ADDITIONAL_METADATA>`, then maybe a `model` line and more reply.
import {
  matchesMarkerLine,
  METADATA_CLOSE,
  METADATA_OPEN,
  MODEL_ROLE_LINE,
  nextFenceState,
  REQUEST_CLOSE,
  REQUEST_OPEN,
  SYSTEM_MESSAGE_OPEN,
  SYSTEM_MESSAGE_PREAMBLE,
  USER_ROLE_LINE
} from './antigravity-task-notice-parser'

const REQUEST_OPEN_LINE = / {0,3}<USER_REQUEST>/y
const WHITESPACE = /\s*/y

const lineEnd = (text: string, from: number): number => {
  const end = text.indexOf('\n', from)
  return end === -1 ? text.length : end
}

const lineAt = (text: string, from: number): string => text.slice(from, lineEnd(text, from))

function skipWhitespace(text: string, from: number): number {
  WHITESPACE.lastIndex = from
  WHITESPACE.exec(text)
  return WHITESPACE.lastIndex
}

const trimBlankLines = (text: string): string => text.replace(/^(?:[ \t]*\n)+/, '').trimEnd()

/** Whether the line with its first text at `from` opens a system message turn, past a `user` line. */
function opensSystemMessage(text: string, from: number): boolean {
  const lineAround = (at: number): string => lineAt(text, text.lastIndexOf('\n', at) + 1)
  const first = lineAround(from)
  const opener = USER_ROLE_LINE.test(first)
    ? lineAround(skipWhitespace(text, lineEnd(text, from)))
    : first
  return (
    matchesMarkerLine(opener, SYSTEM_MESSAGE_OPEN, false) ||
    matchesMarkerLine(opener, SYSTEM_MESSAGE_PREAMBLE, false)
  )
}

/** Searches only move forward, so one cut reads each close once; -1 means none is left or valid. */
type CloseScan = { requestFrom: number; metadataClose: number; metadataEnd: number }

/** Where the turn closed by the `</USER_REQUEST>` at `close` ends: past agy's metadata, or at the
 *  close when the reply ends or a `model` line or system message follows; -1 for a close inside
 *  the request. */
function turnEnd(text: string, close: number, scan: CloseScan): number {
  const end = close + REQUEST_CLOSE.length
  const next = skipWhitespace(text, end)
  if (next === text.length) {
    return end
  }
  if (text.startsWith(METADATA_OPEN, next)) {
    if (scan.metadataClose !== -1 && scan.metadataClose < next) {
      scan.metadataClose = text.indexOf(METADATA_CLOSE, next)
      const metadataEnd = scan.metadataClose + METADATA_CLOSE.length
      scan.metadataEnd =
        scan.metadataClose !== -1 && !lineAt(text, metadataEnd).trim() ? metadataEnd : -1
    }
    return scan.metadataClose === -1 ? -1 : scan.metadataEnd
  }
  return text.slice(end, next).includes('\n') &&
    (MODEL_ROLE_LINE.test(lineAt(text, next)) || opensSystemMessage(text, next))
    ? end
    : -1
}

/** Where an echo whose `user` line ends at `userLineEnd` stops, past a `model` line after it; -1 if none. */
function requestEchoEnd(text: string, userLineEnd: number, scan: CloseScan): number {
  REQUEST_OPEN_LINE.lastIndex = text.lastIndexOf('\n', skipWhitespace(text, userLineEnd)) + 1
  if (!REQUEST_OPEN_LINE.test(text)) {
    return -1
  }
  for (
    let close = text.indexOf(
      REQUEST_CLOSE,
      Math.max(scan.requestFrom, REQUEST_OPEN_LINE.lastIndex)
    );
    close !== -1;
    close = text.indexOf(REQUEST_CLOSE, close + 1)
  ) {
    const end = turnEnd(text, close, scan)
    if (end !== -1) {
      scan.requestFrom = end
      const after = skipWhitespace(text, end)
      return MODEL_ROLE_LINE.test(lineAt(text, after)) ? lineEnd(text, after) : end
    }
  }
  // No later `user` line can find a close either.
  scan.requestFrom = text.length
  return -1
}

/** The reply without echoed `user` turns outside code fences; undefined when it has none. */
export function cutAntigravityRequestEchoes(text: string): string | undefined {
  const normalized = text.replace(/\r\n?/g, '\n')
  const scan: CloseScan = { requestFrom: 0, metadataClose: 0, metadataEnd: -1 }
  const lastOpen = normalized.lastIndexOf(REQUEST_OPEN)
  const kept: string[] = []
  let keptFrom = 0
  let fence: string | undefined
  // An echo's `user` line precedes its open, and none can start once no valid close is left.
  for (let pos = 0; pos < lastOpen && scan.requestFrom < normalized.length;) {
    const end = lineEnd(normalized, pos)
    const line = normalized.slice(pos, end)
    const echoEnd =
      fence === undefined && USER_ROLE_LINE.test(line) ? requestEchoEnd(normalized, end, scan) : -1
    if (echoEnd === -1) {
      fence = nextFenceState(fence, line).opener
      pos = end + 1
      continue
    }
    kept.push(trimBlankLines(normalized.slice(keptFrom, pos)))
    keptFrom = pos = echoEnd
  }
  if (kept.length === 0) {
    return undefined
  }
  kept.push(trimBlankLines(normalized.slice(keptFrom)))
  return kept.filter(Boolean).join('\n\n')
}
