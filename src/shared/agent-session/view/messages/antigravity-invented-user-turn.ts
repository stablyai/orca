import {
  createMarkdownFenceTracker,
  findMarkdownLineEnd,
  skipMarkdownLineBreak
} from '../../../markdown/markdown-fence-scanner'

// Gemini in agy can write past its own turn: a `USER_REQUEST_WAIT_END` line, a `user` line and an
// invented `<USER_REQUEST>` with made-up output. Everything from the marker on is not the reply.
const MARKER = 'USER_REQUEST_WAIT_END'
const USER_ROLE = 'user'
// agy wraps what a user turn carries in one of these two tags.
const TURN_OPENS = ['<USER_REQUEST>', '<SYSTEM_MESSAGE>']
// A streamed reply can stop inside the marker; no shorter start of it is hidden, so a reply may
// end on a line such as `USER_REQUEST`.
const MARKER_START = 'USER_REQUEST_'
// A fence can open on a list item's own line (`- \`\`\`sh`). Its indented closer must not be read
// as the opener of a fence around the rest of the reply.
const LIST_MARKER = / {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]{1,4}/y

/** The next line with text at or after `from`, and where the line after it starts: -1 when the
 *  text ends on this line, null when no such line is left. */
function nextLine(text: string, from: number): { line: string; next: number } | null {
  for (let start = from; start < text.length;) {
    const end = findMarkdownLineEnd(text, start)
    const line = text.slice(start, end).trimEnd()
    if (line) {
      return { line, next: end === text.length ? -1 : skipMarkdownLineBreak(text, end) }
    }
    start = skipMarkdownLineBreak(text, end)
  }
  return null
}

/** Whether the text from `from`, after the marker line, is an invented user turn: a `user` line,
 *  then a line that opens with one of the tags, or as much of that as has arrived. */
function opensInventedTurn(text: string, from: number): boolean {
  const role = nextLine(text, from)
  if (!role) {
    return true
  }
  if (role.next === -1) {
    return USER_ROLE.startsWith(role.line)
  }
  if (role.line !== USER_ROLE) {
    return false
  }
  const tag = nextLine(text, role.next)
  return (
    !tag ||
    TURN_OPENS.some(
      (open) => tag.line.startsWith(open) || (tag.next === -1 && open.startsWith(tag.line))
    )
  )
}

/** Where an Antigravity reply ends: before a marker line that starts an invented user turn, outside
 *  code fences. Unchanged without one, so a reply that only names the marker or the tags is whole. */
export function withoutAntigravityInventedUserTurn(text: string): string {
  if (!text.includes(MARKER_START)) {
    return text
  }
  const fences = createMarkdownFenceTracker()
  let listFence = createMarkdownFenceTracker()
  for (let start = 0; start < text.length;) {
    const end = findMarkdownLineEnd(text, start)
    const next = skipMarkdownLineBreak(text, end)
    if (listFence.insideFence) {
      let indent = start
      while (indent < end && (text.charCodeAt(indent) === 32 || text.charCodeAt(indent) === 9)) {
        indent++
      }
      if (indent > start || end === start) {
        listFence.consumeRange(text, indent, end)
        start = next
        continue
      }
      // A line at column 0 ends the list item, and its fence with it.
      listFence = createMarkdownFenceTracker()
    }
    if (!fences.insideFence) {
      LIST_MARKER.lastIndex = start
      // The delimiter follows the marker's own spaces: further in, it is indented code.
      if (
        LIST_MARKER.test(text) &&
        text.charCodeAt(LIST_MARKER.lastIndex) !== 32 &&
        listFence.consumeRange(text, LIST_MARKER.lastIndex, end)
      ) {
        start = next
        continue
      }
    }
    if (
      !fences.consumeRange(text, start, end) &&
      !fences.insideFence &&
      text.startsWith(MARKER_START, start)
    ) {
      const line = text.slice(start, end).trimEnd()
      if (
        line === MARKER
          ? opensInventedTurn(text, next)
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
