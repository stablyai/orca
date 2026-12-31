// Snapshots serialize cells, not xterm’s pending parser bytes. Carry the incomplete escape after the screen so the next live chunk completes it instead of printing it (Bug E).

import { ownRetainedString } from '../../../text/own-retained-string'
import { classifyTerminalEscapeIntroducer } from './terminal-escape-introducer'
import { shouldDetachTerminalTail } from './terminal-mode-scan-tail'

// Mirror xterm’s VT500 states; C0 controls except ESC/CAN/SUB execute without aborting the sequence.
type ScanState = 'ground' | 'esc' | 'escIntermediate' | 'csi' | 'osc' | 'string'

const ESC = 0x1b
const CAN = 0x18
const SUB = 0x1a
const BEL = 0x07

// Bound unterminated OSC/DCS memory and snapshot size; beyond the cap, carry an inert prefix instead of the sequence.
export const MAX_PARTIAL_ESCAPE_TAIL_LENGTH = 4096

// Past the cap, a bare state prefix would let the continuation print or dispatch as a new command
// (#44623), so replay one that keeps xterm discarding until the sequence ends.
// A non-numeric OSC id aborts the command until BEL/ST.
const INERT_OSC_PREFIX = '\x1b]x;'
// A private marker after a parameter enters DCS_IGNORE until ST.
const INERT_DCS_PREFIX = '\x1bP0<'
const INERT_CSI_PREFIX = '\x1b[0<'
const INERT_PREFIX_BY_STATE_PREFIX: Record<string, string> = {
  '\x1b]': INERT_OSC_PREFIX,
  '\x1bP': INERT_DCS_PREFIX,
  '\x1b[': INERT_CSI_PREFIX
}
// oxlint-disable-next-line no-control-regex -- C0/C1 bytes (including 8-bit ST 0x9c) that can end an open OSC/DCS string.
const STRING_END_BYTE = /[\x07\x18\x1a\x1b\u0080-\u009f]/

const C1_TO_7BIT_PREFIX: Record<number, string> = {
  0x90: '\x1bP',
  0x98: '\x1bX',
  0x9b: '\x1b[',
  0x9d: '\x1b]',
  0x9e: '\x1b^',
  0x9f: '\x1b_'
}

/** VT500 C1 control dispatch inside an open sequence; 0x9c (ST) and other C1 executes return to ground. */
function stateAfterC1Byte(code: number): ScanState {
  return code === 0x9b
    ? 'csi'
    : code === 0x9d
      ? 'osc'
      : code === 0x90 || code === 0x98 || code === 0x9e || code === 0x9f
        ? 'string'
        : 'ground'
}

const ESC_STATE_BY_CLASS: Record<ReturnType<typeof classifyTerminalEscapeIntroducer>, ScanState> = {
  csi: 'csi',
  osc: 'osc',
  string: 'string',
  intermediate: 'escIntermediate',
  execute: 'esc',
  final: 'ground'
}

/** ESC-state transition shared by the fresh-ESC and abort-reprocess paths. */
function stateAfterEscByte(code: number): ScanState {
  return ESC_STATE_BY_CLASS[classifyTerminalEscapeIntroducer(code)]
}

/** Return the incomplete trailing escape (empty when clean), preserving extract(a + b) === extract(extract(a) + b) for incremental ingest. */
export function extractPartialEscapeTail(stream: string): string {
  return scanPartialEscapeTail(stream, false)
}

const STATE_PREFIX: Record<ScanState, string> = {
  ground: '',
  esc: '\x1b',
  escIntermediate: '\x1b ',
  csi: '\x1b[',
  osc: '\x1b]',
  string: '\x1bP'
}

/** More input can extend a capped prefix. A bare ESC still reproduces the original ESC state. */
export function mayBeCappedPartialEscapeTail(tail: string): boolean {
  return (
    tail.startsWith(INERT_OSC_PREFIX) ||
    tail.startsWith(INERT_DCS_PREFIX) ||
    tail.startsWith(INERT_CSI_PREFIX) ||
    tail.startsWith(STATE_PREFIX.escIntermediate)
  )
}

/** Boundary-only fold; its constant-size state is NOT a replayable application tail. */
export function advanceTerminalEscapeBoundary(statePrefix: string, chunk: string): string {
  if (!statePrefix && !chunk.includes('\x1b')) {
    return ''
  }
  return scanPartialEscapeTail(statePrefix + chunk, true)
}

export type PartialEscapeTailState = { readonly tail: string; readonly statePrefix: string }
export const GROUND_PARTIAL_ESCAPE_TAIL_STATE: PartialEscapeTailState = {
  tail: '',
  statePrefix: ''
}
const ESC_PARTIAL_ESCAPE_TAIL_STATE: PartialEscapeTailState = { tail: '\x1b', statePrefix: '\x1b' }
const INERT_OSC_TAIL_STATE: PartialEscapeTailState = {
  tail: INERT_OSC_PREFIX,
  statePrefix: '\x1b]'
}
const INERT_DCS_TAIL_STATE: PartialEscapeTailState = {
  tail: INERT_DCS_PREFIX,
  statePrefix: '\x1bP'
}

function scanPartialEscapeTailWithState(stream: string): PartialEscapeTailState {
  // Only ESC leaves ground, and ESC restarts every open sequence, including OSC and DCS.
  let start = stream.lastIndexOf('\x1b')
  if (start < 0) {
    return GROUND_PARTIAL_ESCAPE_TAIL_STATE
  }
  if (start === stream.length - 1) {
    return ESC_PARTIAL_ESCAPE_TAIL_STATE
  }
  let state: ScanState = 'esc'
  for (let i = start + 1; i < stream.length; i++) {
    const code = stream.charCodeAt(i)
    if (code === CAN || code === SUB) {
      return GROUND_PARTIAL_ESCAPE_TAIL_STATE
    }
    if (code >= 0x80 && code <= 0x9f) {
      state = stateAfterC1Byte(code)
      start = i
    } else if (state === 'esc') {
      state = stateAfterEscByte(code)
      // Ordinary OSC and DCS payload cannot change the state. Avoid re-parsing it on every write.
      if (
        (state === 'osc' || state === 'string') &&
        stream.length - i > 32 &&
        !STRING_END_BYTE.test(stream.slice(i + 1))
      ) {
        break
      }
    } else if (
      (state === 'escIntermediate' && code >= 0x30 && code <= 0x7e) ||
      (state === 'csi' && code >= 0x40 && code <= 0x7e) ||
      (state === 'osc' && code === BEL)
    ) {
      return GROUND_PARTIAL_ESCAPE_TAIL_STATE
    }
    if (state === 'ground') {
      return GROUND_PARTIAL_ESCAPE_TAIL_STATE
    }
  }
  const statePrefix = STATE_PREFIX[state]
  // Normalize C1 openers to 7-bit ESC prefixes so ground-state re-ingest preserves fold equivalence.
  const c1Prefix = C1_TO_7BIT_PREFIX[stream.charCodeAt(start)]
  const tail = c1Prefix ? c1Prefix + stream.slice(start + 1) : stream.slice(start)
  return { tail, statePrefix }
}

function scanPartialEscapeTail(stream: string, stateOnly: boolean): string {
  const result = scanPartialEscapeTailWithState(stream)
  return stateOnly ? result.statePrefix : result.tail
}

const STATE_BY_PREFIX: Record<string, ScanState> = {
  '\x1b': 'esc',
  '\x1b ': 'escIntermediate',
  '\x1b[': 'csi',
  '\x1b]': 'osc',
  '\x1bP': 'string'
}

/** Chars of chunk that finish the escape left open by advanceTerminalEscapeBoundary's statePrefix; a new ESC ends it unconsumed. -1 when it stays open. */
export function openEscapeContinuationLength(statePrefix: string, chunk: string): number {
  let state: ScanState = STATE_BY_PREFIX[statePrefix] ?? 'ground'
  for (let i = 0; i < chunk.length; i++) {
    if (state === 'ground') {
      return i
    }
    const code = chunk.charCodeAt(i)
    if (code === CAN || code === SUB) {
      return i + 1
    }
    if (code >= 0x80 && code <= 0x9f) {
      return stateAfterC1Byte(code) === 'ground' ? i + 1 : i
    }
    switch (state) {
      case 'esc':
        if (code === ESC) {
          return i
        }
        state = stateAfterEscByte(code)
        if (state === 'ground') {
          return i + 1
        }
        break
      case 'escIntermediate':
        if (code === ESC) {
          return i
        }
        if (code >= 0x30 && code <= 0x7e) {
          return i + 1
        }
        break
      case 'csi':
        if (code === ESC) {
          return i
        }
        if (code >= 0x40 && code <= 0x7e) {
          return i + 1
        }
        break
      case 'osc':
      case 'string':
        if (code === BEL && state === 'osc') {
          return i + 1
        }
        // Keep an ESC that may start a new sequence; if it was a split ST, its backslash later completes a no-op ST.
        if (code === ESC) {
          return chunk.charCodeAt(i + 1) === 0x5c ? i + 2 : i
        }
        break
    }
  }
  return state === 'ground' ? chunk.length : -1
}

/** Drop the part of chunk that continues the escape open in statePrefix; empty when the chunk ends first. */
export function skipOpenEscapeContinuation(statePrefix: string, chunk: string): string {
  const length = openEscapeContinuationLength(statePrefix, chunk)
  return length === -1 ? '' : chunk.slice(length)
}

/** Advance the incremental tail and boundary state prefix in one pass, capped by capPartialEscapeTail. */
export function advancePartialEscapeTailWithState(
  pendingTail: string,
  chunk: string,
  firstEscape?: number
): PartialEscapeTailState {
  // Only ESC leaves ground, so no tail + no ESC avoids concatenation and the full chunk walk.
  if (pendingTail.length === 0 && (firstEscape ?? chunk.indexOf('\x1b')) === -1) {
    return GROUND_PARTIAL_ESCAPE_TAIL_STATE
  }
  // An inert string stays inert until a byte that can end it, so large payloads skip the char walk.
  if (
    (pendingTail === INERT_OSC_PREFIX || pendingTail === INERT_DCS_PREFIX) &&
    !STRING_END_BYTE.test(chunk)
  ) {
    return pendingTail === INERT_OSC_PREFIX ? INERT_OSC_TAIL_STATE : INERT_DCS_TAIL_STATE
  }
  const result = scanPartialEscapeTailWithState(pendingTail ? pendingTail + chunk : chunk)
  if (result.tail.length <= MAX_PARTIAL_ESCAPE_TAIL_LENGTH) {
    return shouldDetachTerminalTail(chunk, result.tail)
      ? { tail: ownRetainedString(result.tail), statePrefix: result.statePrefix }
      : result
  }
  return {
    tail: INERT_PREFIX_BY_STATE_PREFIX[result.statePrefix] ?? result.statePrefix,
    statePrefix: result.statePrefix
  }
}

/** Advance the incremental tail, capped by capPartialEscapeTail. */
export function advancePartialEscapeTail(pendingTail: string, chunk: string): string {
  return advancePartialEscapeTailWithState(pendingTail, chunk).tail
}

/** Reuse a pre-computed tail transition when `before` still matches `pendingTail`. */
export function advancePreScannedPartialEscapeTail(
  pendingTail: string,
  chunk: string,
  preScanned?: { before: string; after: string }
): string {
  return preScanned !== undefined && pendingTail === preScanned.before
    ? preScanned.after
    : advancePartialEscapeTail(pendingTail, chunk)
}

const STRING_OPENERS = ']PX^_\x90\x98\x9d\x9e\x9f'

/** An escape to write once more: its C0 controls already ran, and DEL keeps the parser state without running them again. */
export function withoutExecutedControls(escape: string): string {
  let result = ''
  let isOpening = true
  for (let i = 0; i < escape.length; i++) {
    const char = escape[i]!
    // A string holds its controls as payload or ends with one.
    if (isOpening && STRING_OPENERS.includes(char)) {
      return result + escape.slice(i)
    }
    const isControl = char < ' ' && char !== '\x1b'
    result += isControl ? '\x7f' : char
    isOpening &&= isControl || char === '\x1b' || char === '\x7f'
  }
  return result
}

/** Past the cap, replace a tail with an inert prefix in the same parser state. */
export function capPartialEscapeTail(tail: string): string {
  if (tail.length <= MAX_PARTIAL_ESCAPE_TAIL_LENGTH) {
    return tail
  }
  const statePrefix = advanceTerminalEscapeBoundary('', tail)
  return INERT_PREFIX_BY_STATE_PREFIX[statePrefix] ?? statePrefix
}
