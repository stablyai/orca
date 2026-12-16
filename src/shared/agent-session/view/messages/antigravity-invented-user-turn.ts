import {
  createMarkdownFenceTracker,
  findMarkdownLineEnd,
  skipMarkdownLineBreak
} from '../../../markdown/markdown-fence-scanner'

// Gemini in agy can write past its own turn: a `USER_REQUEST_WAIT_END` line, a `user` line and an
// invented `<USER_REQUEST>` with made-up output. Everything from the marker on is not the reply.
const MARKER = 'USER_REQUEST_WAIT_END'
// agy wraps what a user turn carries in one of these two tags.
const INVENTED_TURNS = ['user\n<USER_REQUEST>', 'user\n<SYSTEM_MESSAGE>']
// A streamed reply can stop inside the marker; no shorter start of it is hidden, so a reply may
// end on a line such as `USER_REQUEST`.
const MARKER_START = 'USER_REQUEST_'

/** Whether the text after the marker line is an invented user turn, or as much of one as has arrived. */
function opensInventedTurn(rest: string): boolean {
  const head = rest.trimStart().slice(0, 64).replace(/\s+/g, '\n')
  const arrived = head.trimEnd()
  return INVENTED_TURNS.some((turn) => head.startsWith(turn) || turn.startsWith(arrived))
}

/** Where an Antigravity reply ends: before a marker line that starts an invented user turn, outside
 *  code fences. Unchanged without one, so a reply that only names the marker or the tags is whole. */
export function withoutAntigravityInventedUserTurn(text: string): string {
  if (!text.includes(MARKER_START)) {
    return text
  }
  const fences = createMarkdownFenceTracker()
  for (let start = 0; start < text.length;) {
    const end = findMarkdownLineEnd(text, start)
    const next = skipMarkdownLineBreak(text, end)
    if (
      !fences.consumeRange(text, start, end) &&
      !fences.insideFence &&
      text.startsWith(MARKER_START, start)
    ) {
      const line = text.slice(start, end).trimEnd()
      if (
        line === MARKER
          ? opensInventedTurn(text.slice(next))
          : end === text.length && MARKER.startsWith(line)
      ) {
        return text.slice(0, start).trimEnd()
      }
    }
    start = next
  }
  return text
}

/** A journal row's text as its reply: only an Antigravity assistant row can end early. */
export function journalRowReplyText(itemId: string, role: unknown, text: string): string {
  return role === 'assistant' && itemId.startsWith('legacy:antigravity:')
    ? withoutAntigravityInventedUserTurn(text)
    : text
}
