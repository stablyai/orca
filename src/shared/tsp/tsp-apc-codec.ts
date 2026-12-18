// TSP framing: `ESC _ tsp;<verb>;k=v;…;<body> ESC \` from the program, `r`/`e` messages back on the PTY input.
// Framing rules mirror oh-my-pi packages/tui/src/native/apc.ts (MIT, (c) 2025-2026 Can Bölük, Stencil Labs, Inc.).
import type { TspTerminalVerb } from './tsp-wire-messages'

/** One APC message: verb, parameters and the still-encoded body. */
export type TspRawMessage = {
  readonly verb: string
  readonly params: Readonly<Record<string, string>>
  readonly body: string
}

/** Longest APC a terminal takes; longer ones are abandoned silently. */
export const TSP_MAX_APC_BYTES = 262_144
export const TSP_MAX_FRAME_BYTES = 400_000_000
export const TSP_MAX_MESSAGE_BYTES = 25_165_824

/** xterm hands APC data over without its identifier char, so `tsp;…` arrives as `sp;…`. */
const XTERM_APC_PREFIX = 'sp;'
const PARAM_RE = /^([A-Za-z0-9_-]+)=([\x21-\x3a\x3c-\x7e]*)$/
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/
const C1_RE = /[\u0080-\u009f]/g

export function utf8ByteLength(text: string): number {
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) {
      bytes += 1
    } else if (code < 0x800) {
      bytes += 2
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        i++
      } else {
        bytes += 3
      }
    } else {
      bytes += 3
    }
  }
  return bytes
}

/** Split text after `tsp;` into verb, params and body: a segment is a param only if `key=value` and another `;` follows. */
export function splitTspPayload(payload: string): TspRawMessage | null {
  const verbEnd = payload.indexOf(';')
  const verb = verbEnd === -1 ? payload : payload.slice(0, verbEnd)
  if (verb.length === 0) {
    return null
  }
  const params: Record<string, string> = {}
  let rest = verbEnd === -1 ? '' : payload.slice(verbEnd + 1)
  for (;;) {
    const semi = rest.indexOf(';')
    if (semi === -1) {
      break
    }
    const match = PARAM_RE.exec(rest.slice(0, semi))
    if (!match) {
      break
    }
    params[match[1]] = match[2]
    rest = rest.slice(semi + 1)
  }
  return { verb, params, body: rest }
}

/** Parse xterm's APC `data` (identifier stripped); null when it is not a TSP message. */
export function parseXtermTspApc(data: string): TspRawMessage | null {
  if (!data.startsWith(XTERM_APC_PREFIX)) {
    return null
  }
  return splitTspPayload(data.slice(XTERM_APC_PREFIX.length))
}

/** A `hello` query: programs send one only when they start, so it marks a new program. */
export function isTspHelloQuery(data: string): boolean {
  const message = parseXtermTspApc(data)
  if (message?.verb !== 'q' || !message.body.includes('"hello"')) {
    return false
  }
  try {
    const body: unknown = JSON.parse(message.body)
    return typeof body === 'object' && body !== null && 'q' in body && body.q === 'hello'
  } catch {
    return false
  }
}

export type TspChunkResult = {
  /** The whole message once complete (unchunked messages pass straight through). */
  readonly message: TspRawMessage | null
  /** Error event messages for dropped partial messages. */
  readonly errors: readonly string[]
}

type PendingChunks = {
  verb: string
  params: Record<string, string>
  parts: string[]
  bytes: number
}

/** A sequence is one `c` id carried by one verb: another verb with the same id interrupts it. */
type ChunkSequence = { readonly id: string; readonly verb: string }

function isSameSequence(sequence: ChunkSequence | null, id: string | undefined, verb: string) {
  return sequence !== null && sequence.id === id && sequence.verb === verb
}

/** Joins chunked messages (`c=<id>`, `m=1` on all but the last); anything else mid-chunk interrupts. */
export class TspChunkAssembler {
  #pending: (ChunkSequence & { entry: PendingChunks }) | null = null
  /** An oversized message whose remaining chunks are swallowed. */
  #discarding: ChunkSequence | null = null

  feed(message: TspRawMessage): TspChunkResult {
    const id = message.params.c
    const errors: string[] = []
    if (isSameSequence(this.#discarding, id, message.verb)) {
      if (message.params.m !== '1') {
        this.#discarding = null
      }
      return { message: null, errors }
    }
    this.#discarding = null
    const pending = this.#pending
    if (pending && !isSameSequence(pending, id, message.verb)) {
      errors.push(`chunked ${pending.entry.verb} message c=${pending.id} dropped: interrupted`)
      this.#pending = null
    }
    if (id === undefined) {
      return { message, errors }
    }
    let entry = this.#pending?.entry
    if (!entry) {
      const { c: _c, m: _m, ...params } = message.params
      entry = { verb: message.verb, params, parts: [], bytes: 0 }
      this.#pending = { id, verb: message.verb, entry }
    }
    if (message.body.length > 0) {
      const { parts } = entry
      // Fold the suffix of parts no longer than the running total into one join: a merged part at least doubles, so each byte is copied O(log n) times.
      let start = parts.length
      let length = message.body.length
      while (start > 0 && parts[start - 1].length <= length) {
        start--
        length += parts[start].length
      }
      if (start === parts.length) {
        parts.push(message.body)
      } else {
        const merged = parts.splice(start)
        merged.push(message.body)
        parts.push(merged.join(''))
      }
      entry.bytes += utf8ByteLength(message.body)
    }
    const limit = entry.verb === 'f' ? TSP_MAX_FRAME_BYTES : TSP_MAX_MESSAGE_BYTES
    if (entry.bytes > limit) {
      errors.push(`chunked ${entry.verb} message c=${id} dropped: over ${limit} bytes`)
      this.#pending = null
      if (message.params.m === '1') {
        this.#discarding = { id, verb: entry.verb }
      }
      return { message: null, errors }
    }
    if (message.params.m === '1') {
      return { message: null, errors }
    }
    this.#pending = null
    return {
      message: { verb: entry.verb, params: entry.params, body: entry.parts.join('') },
      errors
    }
  }

  /** Drop partial messages silently (RIS, program exit). */
  clear(): void {
    this.#pending = null
    this.#discarding = null
  }
}

/** Strict standard base64 (no whitespace, no url alphabet); null when malformed. */
export function decodeTspBase64(body: string): Uint8Array | null {
  if (body.length % 4 !== 0 || !BASE64_RE.test(body)) {
    return null
  }
  const binary = atob(body)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

/** `apc` everywhere but Windows, whose ConPTY passes only the OSC 877 form to the program. */
export type TspReplyEncoding = 'apc' | 'osc877'

/** Encode a terminal → program message. C1 controls are escaped so no reader takes one for a terminator. */
export function encodeTspToProgram(
  verb: TspTerminalVerb,
  value: unknown,
  encoding: TspReplyEncoding
): string {
  const json = JSON.stringify(value).replace(
    C1_RE,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
  return encoding === 'apc'
    ? `\x1b_tsp;${verb};${json}\x1b\\`
    : `\x1b]877;tsp;${verb};${json}\x1b\\`
}
