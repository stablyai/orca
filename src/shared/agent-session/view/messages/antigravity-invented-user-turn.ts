import {
  createMarkdownFenceTracker,
  findMarkdownLineEnd,
  skipMarkdownLineBreak
} from '../../../markdown/markdown-fence-scanner'
import { isQuietBotResult } from '../../../bot-quiet-result'
import {
  METADATA_CLOSE,
  METADATA_OPEN,
  REQUEST_CLOSE,
  REQUEST_OPEN
} from './antigravity-task-notice-parser'

// Gemini in agy can write past its own turn: a `USER_REQUEST_WAIT_END` line, a `user` line and an
// invented `<USER_REQUEST>` with made-up output. Everything from the marker on is not the reply.
const MARKER = 'USER_REQUEST_WAIT_END'
const USER_ROLE = 'user'
// agy wraps what a user turn carries in one of these two tags.
const TURN_OPENS = [REQUEST_OPEN, '<SYSTEM_MESSAGE>']
// A streamed reply can stop inside the marker; no shorter start of it is hidden, so a reply may
// end on a line such as `USER_REQUEST`.
const MARKER_START = 'USER_REQUEST_'
// A fence can open on a list item's own line (`- \`\`\`sh`). Its indented closer must not be read
// as the opener of a fence around the rest of the reply.
const LIST_MARKER = / {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]{1,4}/y

const QUIET_START = /^[ \r\n]{0,3}[`*_]*NO_REPLY/
const MODEL_LINE = /^ {0,3}model[ \t]*$/m

/** Where a line's indentation ends, and the column that is, with tabs at stops of four. */
function indentation(text: string, start: number, end: number): { at: number; column: number } {
  let at = start
  let column = 0
  for (; at < end; at++) {
    const code = text.charCodeAt(at)
    if (code === 32) {
      column += 1
    } else if (code === 9) {
      column += 4 - (column % 4)
    } else {
      break
    }
  }
  return { at, column }
}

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
function opensInventedTurn(text: string, from: number, opens = TURN_OPENS): boolean {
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
    opens.some(
      (open) => tag.line.startsWith(open) || (tag.next === -1 && open.startsWith(tag.line))
    )
  )
}

export const opensWithQuietMarker = (text: string): boolean => QUIET_START.test(text)

/** Whether an invented request stops before its end. A `model` line may start a real answer. */
function isCutOffRequest(turn: string): boolean {
  if (MODEL_LINE.test(turn)) {
    return false
  }
  const close = turn.indexOf(REQUEST_CLOSE)
  if (close === -1) {
    return true
  }
  const after = turn.slice(close + REQUEST_CLOSE.length).trim()
  return (
    METADATA_OPEN.startsWith(after) ||
    (after.startsWith(METADATA_OPEN) && !after.includes(METADATA_CLOSE))
  )
}

/** A line of `NO_REPLY` alone. One that opens a code fence starts an answer, not a quiet reply. */
function isQuietLine(line: string): boolean {
  return isQuietBotResult(line) && !createMarkdownFenceTracker().consumeRange(line, 0, line.length)
}

/** The `NO_REPLY` lines a reply opens with, when only a cut-off invented request follows them. */
function quietMarkerBeforeCutOffRequest(text: string): string | undefined {
  let end = 0
  for (
    let line = nextLine(text, 0);
    line && line.next !== -1 && isQuietLine(line.line);
    line = nextLine(text, end)
  ) {
    end = line.next
  }
  return end > 0 && opensInventedTurn(text, end, [REQUEST_OPEN]) && isCutOffRequest(text.slice(end))
    ? text.slice(0, end).trimEnd()
    : undefined
}

/** Where an Antigravity reply ends: after opening `NO_REPLY` lines with only a cut-off request below,
 *  or before a marker line that starts an invented user turn, outside code fences. Unchanged without
 *  one, so a reply that only names the marker or the tags is whole. */
export function withoutAntigravityInventedUserTurn(text: string): string {
  const quiet = opensWithQuietMarker(text) ? quietMarkerBeforeCutOffRequest(text) : undefined
  if (quiet !== undefined) {
    return quiet
  }
  if (!text.includes(MARKER_START)) {
    return text
  }
  const fences = createMarkdownFenceTracker()
  let listFence = createMarkdownFenceTracker()
  // The column the open list item's content starts at.
  let listContent = 0
  for (let start = 0; start < text.length;) {
    const end = findMarkdownLineEnd(text, start)
    const next = skipMarkdownLineBreak(text, end)
    if (listFence.insideFence) {
      const indent = indentation(text, start, end)
      if (indent.at === end || indent.column >= listContent) {
        // Four or more columns into the item, a delimiter is code, not the closer.
        if (indent.column - listContent <= 3) {
          listFence.consumeRange(text, indent.at, end)
        }
        start = next
        continue
      }
      // A line left of the item's content ends the item, and its fence with it.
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
        listContent = 0
        for (let at = start; at < LIST_MARKER.lastIndex; at++) {
          listContent += text.charCodeAt(at) === 9 ? 4 - (listContent % 4) : 1
        }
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
