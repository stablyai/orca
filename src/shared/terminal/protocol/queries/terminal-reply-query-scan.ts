import { findCsiFinalByteIndex } from './terminal-reply-query-extraction'
import { parseTerminalOscColorQuery } from './terminal-osc-color-reply'

const ESC = '\x1b'
const MAX_PENDING_QUERY_CHARS = 4096
/* oxlint-disable no-control-regex -- terminal query grammars contain ESC by definition */
const QUERY_START = /[\x1b\x90\x9b\x9d]/g
const OSC_END = /[\x07\x18\x1a\x1b\x80-\x9f]/g
const DCS_END = /[\x18\x1a\x1b\x80-\x9f]/g
const DEVICE_ATTRIBUTES_QUERY_RE = new RegExp('^\\u001b\\[[?>=]?[0-9;]*c$')
const MODE_QUERY_RE = new RegExp('^\\u001b\\[\\??[0-9;]+\\$p$')
/* oxlint-enable no-control-regex */

export type TerminalReplyQuerySequence = {
  data: string
  startSeq: number
  endSeq: number
}

export type TerminalReplyQueryScanState = {
  pending: string
  pendingStartSeq: number | null
}

export const EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE: TerminalReplyQueryScanState = {
  pending: '',
  pendingStartSeq: null
}

/** Scrollback snapshots omit control bytes, so late views must replay queries once.
 * 2031 subscribe/withdraw are state, not queries: carry both or a retired TUI subscription remains armed (#9993). */
export function isReplayableCsi(sequence: string): boolean {
  const final = sequence.at(-1)
  if (final === 'c') {
    return DEVICE_ATTRIBUTES_QUERY_RE.test(sequence)
  }
  if (final === 'p') {
    return MODE_QUERY_RE.test(sequence)
  }
  return (
    sequence === '\x1b[5n' ||
    sequence === '\x1b[6n' ||
    sequence === '\x1b[?6n' ||
    sequence === '\x1b[?996n' ||
    sequence === '\x1b[>q' ||
    sequence === '\x1b[14t' ||
    sequence === '\x1b[16t' ||
    sequence === '\x1b[18t' ||
    sequence === '\x1b[?u' ||
    sequence === '\x1b[?2031h' ||
    // Replay only exact withdrawal; combined DECRST would also change unrelated modes in the attaching emulator.
    sequence === '\x1b[?2031l'
  )
}

function boundedPending(input: string, startIndex: number): string {
  return input.slice(startIndex, startIndex + MAX_PENDING_QUERY_CHARS)
}

export function scanTerminalReplyQuerySequences(
  data: string,
  chunkStartSeq: number,
  previous: TerminalReplyQueryScanState,
  recovery?: { ascii: boolean }
): { queries: TerminalReplyQuerySequence[]; state: TerminalReplyQueryScanState } {
  const continuesPending =
    previous.pendingStartSeq !== null &&
    previous.pendingStartSeq + previous.pending.length === chunkStartSeq
  const pending = continuesPending ? previous.pending : ''
  const input = pending + data
  const inputStartSeq = chunkStartSeq - pending.length
  const queries: TerminalReplyQuerySequence[] = []
  let offset = 0

  const covered = recovery !== undefined
  const searchC1 = covered && (!recovery.ascii || pending.length !== 0)
  while (offset < input.length) {
    let candidateIndex: number
    if (searchC1) {
      QUERY_START.lastIndex = offset
      candidateIndex = QUERY_START.test(input) ? QUERY_START.lastIndex - 1 : -1
    } else {
      candidateIndex = input.indexOf(ESC, offset)
    }
    if (candidateIndex === -1) {
      break
    }
    if (candidateIndex + 1 >= input.length) {
      const nextPending = boundedPending(input, candidateIndex)
      return {
        queries,
        state: { pending: nextPending, pendingStartSeq: inputStartSeq + candidateIndex }
      }
    }

    let endIndex = -1
    let matches = false
    let sharedEscape = false
    const c1 = searchC1 && input[candidateIndex] !== ESC
    const kind = c1
      ? String.fromCharCode(input.charCodeAt(candidateIndex) - 0x40)
      : input[candidateIndex + 1]
    const body = candidateIndex + (c1 ? 1 : 2)
    if (kind === '[') {
      endIndex = findCsiFinalByteIndex(input, body, searchC1)
      // Skip allocating a substring for SGR, cursor movement and other non-query CSI.
      if (endIndex !== -1 && 'cpnqtuhl'.includes(input[endIndex]!)) {
        const csi = c1
          ? `\x1b[${input.slice(body, endIndex + 1)}`
          : input.slice(candidateIndex, endIndex + 1)
        matches = isReplayableCsi(csi)
      }
    } else if (kind === ']') {
      const osc = parseTerminalOscColorQuery(input, candidateIndex, covered)
      if (osc.kind === 'match') {
        endIndex = osc.endIndex - 1
        sharedEscape = input[endIndex] === ESC
        matches = true
      } else if (osc.kind !== 'partial') {
        if (c1) {
          // The snapshot tracker can omit a C1 title or link. Keep its raw prefix until a terminator.
          OSC_END.lastIndex = body
          if (OSC_END.test(input)) {
            endIndex = OSC_END.lastIndex - 2
          }
        } else {
          endIndex = body - 1
        }
      }
    } else if (kind === 'P') {
      // Stop at the first cancellation or new escape. A later ST may belong to an unrelated command.
      DCS_END.lastIndex = body
      if (DCS_END.test(input)) {
        const stop = DCS_END.lastIndex - 1
        const esc = input[stop] === ESC
        if (!esc || covered || stop + 1 < input.length) {
          const st = esc && input[stop + 1] === '\\'
          if (st || input[stop] === '\x9c' || (esc && covered)) {
            endIndex = st ? stop + 1 : stop
            sharedEscape = esc && !st
            matches = input.startsWith('$q', body) || input.startsWith('+q', body)
          } else {
            endIndex = stop - 1
          }
        }
      }
    } else {
      endIndex = candidateIndex
    }

    if (endIndex === -1) {
      const nextPending = boundedPending(input, candidateIndex)
      return {
        queries,
        state: { pending: nextPending, pendingStartSeq: inputStartSeq + candidateIndex }
      }
    }
    // ESC dispatches the previous string and also begins the next one. A standalone replay needs ST.
    if (matches) {
      const sequence = input.slice(candidateIndex, endIndex + 1)
      queries.push({
        data: sharedEscape ? `${sequence}\\` : sequence,
        startSeq: inputStartSeq + candidateIndex,
        endSeq: inputStartSeq + endIndex + (sharedEscape ? 0 : 1)
      })
    }
    offset = sharedEscape ? endIndex : endIndex + 1
  }

  return { queries, state: EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE }
}
