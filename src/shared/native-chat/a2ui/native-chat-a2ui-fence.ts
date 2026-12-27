// Pulls ```a2ui fence blocks out of assistant text and parses each body into wire envelopes.
// The grammar mirrors the visuals directive's fenceStep: backtick/tilde, 3+ markers, ≤3-space
// indent, a backtick opener's info string holds no backticks, and the closer is the same char at
// opener length or more. An unterminated fence at EOF emits its body so far — the truncated JSON
// is malformed and the render layer shows a code block, which is the streaming self-heal.

import * as z from 'zod'

import { errorMessage } from '../../errors/error-message'
import { A2uiMessageSchema, type A2uiWireMessage } from './native-chat-a2ui-schemas'

// CommonMark fences: a backtick opener's info string has no backtick; a closer has no info string.
const FENCE_OPEN = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/

/** The info-string word that marks a fence as a2ui; the render layer matches remark's language class against it. */
export const NATIVE_CHAT_A2UI_FENCE_LANG = 'a2ui'

/** Bounds a fence body. Surfaces are React trees, not iframes, so half the visuals' 512 KiB. */
export const NATIVE_CHAT_A2UI_MAX_FENCE_LENGTH = 256 * 1024

export type A2uiFenceBlock = { text: string; start: number; end: number }

export type A2uiFenceParse =
  | { status: 'parsed'; messages: readonly A2uiWireMessage[] }
  | { status: 'malformed'; reason: string }

type OpenA2uiFence = { marker: string; start: number; body: string[] }

/** A closer ends the fence when it is the same char, at least as long, and carries no info. */
function closesFence(bare: string, marker: string): boolean {
  const closer = FENCE_CLOSE.exec(bare)?.[1]
  return closer !== undefined && closer[0] === marker[0] && closer.length >= marker.length
}

/** The block a collected fence spells, or null when its body is over the cap. */
function toBlock(open: OpenA2uiFence, end: number): A2uiFenceBlock | null {
  const text = open.body.join('\n')
  return text.length <= NATIVE_CHAT_A2UI_MAX_FENCE_LENGTH ? { text, start: open.start, end } : null
}

/** Every a2ui fence in the text: body plus char offsets, in order. Other fences stay code. */
export function extractA2uiFences(text: string): readonly A2uiFenceBlock[] {
  const blocks: A2uiFenceBlock[] = []
  let fence: string | null = null
  let open: OpenA2uiFence | null = null
  let cursor = 0
  for (const line of text.split('\n')) {
    const bare = line.replace(/\r$/, '')
    if (open) {
      if (closesFence(bare, open.marker)) {
        // The closer is consumed even when the body is over the cap and the block is skipped.
        // The body ends before the newline that precedes the closer line.
        const block = toBlock(open, cursor - 1)
        if (block) {
          blocks.push(block)
        }
        open = null
      } else {
        open.body.push(line)
      }
    } else if (fence) {
      if (closesFence(bare, fence)) {
        fence = null
      }
    } else {
      const opener = FENCE_OPEN.exec(bare)
      if (opener) {
        const marker = opener[1]
        // The info string starts after the whole match — indent included.
        const [lang] = bare
          .slice(opener.index + opener[0].length)
          .trim()
          .split(/\s+/)
        if (lang === NATIVE_CHAT_A2UI_FENCE_LANG) {
          open = { marker, start: cursor + line.length + 1, body: [] }
        } else {
          fence = marker
        }
      }
    }
    cursor += line.length + 1
  }
  if (open) {
    // Unterminated at EOF: emit the body so far; its truncated JSON parses malformed.
    const block = toBlock(open, text.length)
    if (block) {
      blocks.push(block)
    }
  }
  return blocks
}

/** One fence body's JSON — a bare envelope, an array of them, or one message per line — as parsed messages, or why not. */
export function parseA2uiFenceSource(source: string): A2uiFenceParse {
  // The hosts parse a mounted fence's body directly, so the cap extractA2uiFences enforces holds
  // here too: an oversized valid envelope stays malformed and the render layer shows code.
  if (source.length > NATIVE_CHAT_A2UI_MAX_FENCE_LENGTH) {
    return {
      status: 'malformed',
      reason: `fence body exceeds ${NATIVE_CHAT_A2UI_MAX_FENCE_LENGTH} characters`
    }
  }
  // The whole body first: a bare object or a JSON array parses in one shot, as before.
  const whole = tryParseJson(source)
  if (whole !== PARSE_FAILED) {
    const items = Array.isArray(whole) ? whole : [whole]
    const messages: A2uiWireMessage[] = []
    for (const item of items) {
      const result = A2uiMessageSchema.safeParse(item)
      if (!result.success) {
        return { status: 'malformed', reason: failureReason(result.error) }
      }
      messages.push(result.data)
    }
    return { status: 'parsed', messages }
  }
  // Line by line then: a message may span lines and a reply that streams ends mid-message, so
  // each line extends a buffer until it parses; every completed buffer is a message. A bad line
  // costs its own message, not the fence.
  const messages: A2uiWireMessage[] = []
  let firstFailure: string | undefined
  const emitAll = (data: unknown): void => {
    for (const item of Array.isArray(data) ? data : [data]) {
      const result = A2uiMessageSchema.safeParse(item)
      if (result.success) {
        messages.push(result.data)
      } else {
        firstFailure ??= failureReason(result.error)
      }
    }
  }
  let buffer = ''
  for (const line of source.split('\n')) {
    const candidate = buffer === '' ? line : `${buffer}\n${line}`
    const data = tryParseJson(candidate)
    if (data !== PARSE_FAILED) {
      emitAll(data)
      buffer = ''
      continue
    }
    // The merge failed: a buffer that parses on its own is a whole message the merge broke,
    // so it emits and the line starts over; a buffer that never parses is poison (prose, a
    // stray comment) and a line opening a new envelope abandons it instead of dragging the
    // poison into the next message.
    const own = buffer === '' ? PARSE_FAILED : tryParseJson(buffer)
    if (own !== PARSE_FAILED) {
      emitAll(own)
      buffer = line
    } else {
      buffer = ENVELOPE_OPENERS.test(line.trimStart()) && buffer !== '' ? line : candidate
    }
  }
  // The stream's last line may complete a message with no newline after it.
  if (buffer !== '') {
    const tail = tryParseJson(buffer)
    if (tail !== PARSE_FAILED) {
      emitAll(tail)
    }
  }
  if (messages.length === 0) {
    return { status: 'malformed', reason: firstFailure ?? 'no a2ui message on any line' }
  }
  return { status: 'parsed', messages }
}

const PARSE_FAILED = Symbol('a2ui-fence-parse-failed')
const ENVELOPE_OPENERS = /[{[]/

function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return PARSE_FAILED
  }
}

/** The first thing wrong: a union's first member's first issue, or the parse error itself. */
function failureReason(error: unknown): string {
  if (error instanceof z.ZodError) {
    const issue = error.issues[0]
    // An empty union member list falls back to the issue itself rather than crashing the reason.
    const detail = issue.code === 'invalid_union' ? (issue.errors[0]?.[0] ?? issue) : issue
    const path = detail.path.join('.')
    return path.length > 0 ? `${path}: ${detail.message}` : detail.message
  }
  return errorMessage(error)
}
