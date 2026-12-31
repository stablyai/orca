import { capPartialEscapeTail } from '../escape/terminal-partial-escape-tail'
import { parseXColorSpec } from './terminal-view-attributes'
import { findCsiFinalByteIndex } from './terminal-reply-query-extraction'
import { parseTerminalOscColorQuery, parseTerminalOscTerminator } from './terminal-osc-color-reply'

const ESC = '\x1b'
const MAX_PENDING_QUERY_CHARS = 4096
/* oxlint-disable no-control-regex -- terminal query grammars contain ESC by definition */
const AFTER_ESC = /^\x1b[\x00-\x17\x19\x1c-\x1f\x7f]+/
const CSI_CONTROLS = /[\x00-\x17\x19\x1c-\x1f\x7f]/g
const DCS_REQUEST = /[0-9:;\x00-\x17\x19\x1c-\x1f\x7f]*[$+][\x00-\x17\x19\x1c-\x1f\x7f]*q/y
const RECOVERED_OSC = /^0*(4|1[012]|52|7501);/
const OSC_IGNORED = /[\x00-\x06\x08-\x17\x19\x1c-\x1f]/g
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
  retained?: string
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
    sequence === '\x1b[>0q' ||
    sequence === '\x1b[14t' ||
    sequence === '\x1b[16t' ||
    sequence === '\x1b[18t' ||
    sequence === '\x1b[?u' ||
    sequence === '\x1b[?2031h' ||
    // Replay only exact withdrawal; combined DECRST would also change unrelated modes in the attaching emulator.
    sequence === '\x1b[?2031l'
  )
}

// xterm answers reports using the first parameter, including leading zeros and subparameters.
function isResumedReport(sequence: string): boolean {
  const body = sequence.slice(2)
  switch (sequence.at(-1) ?? '') {
    case 'n':
      return /^(?:0*[56]|\?0*(?:6|996))(?:[:;][0-9:;]*)?n$/.test(body)
    case 't':
      return /^0*1[468](?:[:;][0-9:;]*)?t$/.test(body)
    case 'c':
      return /^[?>=]?[0-9:;]*c$/.test(body)
    case 'p':
      return /^\??[0-9:;]*\$p$/.test(body)
    case 'q':
      return /^>0*(?:[:;][0-9:;]*)?q$/.test(body)
    case 'u':
      return /^\?[0-9:;]*u$/.test(body)
    default:
      return false
  }
}

// Only the last valid set per palette index affects the final screen. Keep the unfinished pair too.
function compactPalettePrefix(payload: string): string {
  const fields = payload.split(';')
  const sets = new Map<number, string>()
  let query = false
  let i = 0
  for (; i + 2 < fields.length; i += 2) {
    const raw = fields[i]!
    const index = Number(raw)
    if (index > 255 || !/^\d+$/.test(raw)) {
      continue
    }
    const spec = fields[i + 1]!
    if (spec === '?') {
      query = true
    } else if (parseXColorSpec(spec)) {
      sets.set(index, spec)
    }
  }
  let prefix = query ? '\x1b]4;0;?;' : '\x1b]4;'
  for (const [index, spec] of sets) {
    prefix += `${index};${spec};`
  }
  const index = fields[i]!.replace(/^0+(?=\d)/, '')
  const spec = fields[i + 1]
  prefix += index.length <= 3 ? index : 'x'
  return spec === undefined ? prefix : `${prefix};${boundedColorSpec(spec)}`
}

// Even rgb:ffff/ffff/ffff fits in 18 characters. A longer value cannot become valid.
function boundedColorSpec(spec: string): string {
  return spec.length <= 18 ? spec : 'x'
}

// This prefix is only for matching a future suffix on resume. The phone still has the full command.
export function compactResumeQueryPrefix(tail: string): string {
  const text = tail.replace(AFTER_ESC, ESC)
  const body = text.slice(2)
  if (text.startsWith('\x1b]')) {
    const osc = body.replace(OSC_IGNORED, '').replace(/^0+(?=\d)/, '')
    if (osc.startsWith('7501;')) {
      const value = osc.slice(5).trim()
      return value === '' || value === '?' ? `\x1b]7501;${value}` : '\x1b]x;'
    }
    if (osc.startsWith('52;')) {
      return '\x1b]52;'
    }
    if (osc.startsWith('4;')) {
      return compactPalettePrefix(osc.slice(2))
    }
    if (/^1[012];/.test(osc)) {
      // Three special colors and one ignored field to keep a later suffix in its original position.
      return `\x1b]${osc.split(';', 5).map(boundedColorSpec).join(';')}`
    }
    return /^\d{0,4}$/.test(osc) ? `\x1b]${osc}` : '\x1b]x;'
  }
  if (text.startsWith('\x1bP')) {
    const request = /^[\d:;]*([$+]?)(q|$)/.exec(body.replace(CSI_CONTROLS, ''))
    return request ? `\x1bP${request[1]}${request[2]}` : '\x1bP0<'
  }
  if (text.startsWith('\x1b[')) {
    // Reports depend on the first parameter, private prefix and intermediate, never the later values.
    const params = /^([?>=]?)(\d*)([:;][\d:;]*)?(\$?)$/.exec(body.replace(CSI_CONTROLS, ''))
    if (params) {
      const first = params[2]!.replace(/^0+(?=\d)/, '')
      return `\x1b[${params[1]}${first.slice(0, 4)}${params[3] ? ';' : ''}${params[4]}`
    }
  }
  return capPartialEscapeTail(text)
}

function boundedPending(input: string, startIndex: number): string {
  return input.slice(startIndex, startIndex + MAX_PENDING_QUERY_CHARS)
}

// On warm resume preserve palette changes in mixed set/report commands. Clipboard writes are historical.
function resumedOsc(
  input: string,
  body: number,
  isResume: boolean
): { end: number; retained?: string } | null {
  OSC_END.lastIndex = body
  if (!OSC_END.test(input)) {
    return null
  }
  const stop = OSC_END.lastIndex - 1
  const term = parseTerminalOscTerminator(input, stop, true)
  if (term.kind !== 'complete') {
    return null
  }
  const value = input.slice(body, stop).replace(OSC_IGNORED, '')
  const match = RECOVERED_OSC.exec(value)
  if (!match) {
    return null
  }
  const end = term.endIndex - 1
  const id = match[1]
  if (id === '52') {
    return isResume ? { end } : null
  }
  const payload = value.slice(match[0].length)
  if (id === '7501') {
    return payload.trim() === '?' ? { end } : null
  }
  if (!payload.includes('?')) {
    return null
  }
  // Empty slots keep the following colors in place without emitting a reply.
  const slots = payload.split(';')
  let query = false
  let change = false
  for (let i = id === '4' ? 1 : 0; i < slots.length; i += id === '4' ? 2 : 1) {
    if (slots[i] === '?') {
      slots[i] = ''
      query = true
    } else if (slots[i]) {
      change = true
    }
  }
  if (!query) {
    return null
  }
  return change ? { end, retained: `\x1b]${id};${slots.join(';')}\x1b\\` } : { end }
}

/** `anyReport`: every form that xterm answers, not only the usual ones. */
type Recovery = { ascii: boolean; resume?: boolean; anyReport?: boolean }
type StringEnd = { endIndex: number; matches: boolean; retained?: string }
const PARTIAL: StringEnd = { endIndex: -1, matches: false }

function scanOsc(input: string, start: number, body: number, recovery?: Recovery): StringEnd {
  const osc = parseTerminalOscColorQuery(input, start, recovery !== undefined)
  if (osc.kind === 'match') {
    return { endIndex: osc.endIndex - 1, matches: true }
  }
  if (recovery?.resume || recovery?.anyReport) {
    const extra = resumedOsc(input, body, recovery.resume === true)
    if (extra) {
      return { endIndex: extra.end, matches: true, retained: extra.retained }
    }
  }
  if (osc.kind === 'partial') {
    return PARTIAL
  }
  if (input[start] === ESC) {
    return { endIndex: body - 1, matches: false }
  }
  // The snapshot tracker can omit a C1 title or link. Keep its raw prefix until a terminator.
  OSC_END.lastIndex = body
  return OSC_END.test(input) ? { endIndex: OSC_END.lastIndex - 2, matches: false } : PARTIAL
}

function isDcsRequest(input: string, body: number, recovery?: Recovery): boolean {
  if (recovery?.resume) {
    DCS_REQUEST.lastIndex = body
    return DCS_REQUEST.test(input)
  }
  return input.startsWith('$q', body) || input.startsWith('+q', body)
}

// Return only the controls executed inside a report. A non-query must pass through untouched.
function csiRemainder(csi: string, consumed: number, recovery?: Recovery): string | undefined {
  if (isReplayableCsi(csi) || (recovery?.anyReport && isResumedReport(csi))) {
    return ''
  }
  if (recovery?.resume && isResumedReport(csi.replace(CSI_CONTROLS, ''))) {
    return csi.slice(Math.max(2, consumed)).match(CSI_CONTROLS)?.join('') ?? ''
  }
  return undefined
}

export function scanTerminalReplyQuerySequences(
  data: string,
  chunkStartSeq: number,
  previous: TerminalReplyQueryScanState,
  recovery?: Recovery
): {
  queries: TerminalReplyQuerySequence[]
  state: TerminalReplyQueryScanState
  hasEscControl: boolean
} {
  const continuesPending =
    previous.pendingStartSeq !== null &&
    previous.pendingStartSeq + previous.pending.length === chunkStartSeq
  const pending = continuesPending ? previous.pending : ''
  const input = pending + data
  const inputStartSeq = chunkStartSeq - pending.length
  const queries: TerminalReplyQuerySequence[] = []
  let offset = 0
  let hasEscControl = false

  const covered = recovery !== undefined
  // A warm gap must keep color-scheme subscription and withdrawal where they appeared.
  const queryFinals = recovery?.resume ? 'cpnqtu' : 'cpnqtuhl'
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
        hasEscControl,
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
    let retained: string | undefined
    if (kind === '[') {
      endIndex = findCsiFinalByteIndex(input, body, searchC1)
      // Skip allocating a substring for SGR, cursor movement and other non-query CSI.
      if (endIndex !== -1 && queryFinals.includes(input[endIndex]!)) {
        const csi = c1
          ? `\x1b[${input.slice(body, endIndex + 1)}`
          : input.slice(candidateIndex, endIndex + 1)
        retained = csiRemainder(csi, pending.length - body + 2, recovery)
        matches = retained !== undefined
      }
    } else if (kind === ']') {
      const result = scanOsc(input, candidateIndex, body, recovery)
      endIndex = result.endIndex
      matches = result.matches
      retained = result.retained
      sharedEscape = input[endIndex] === ESC
    } else if (kind === 'P') {
      // Stop at the first cancellation or new escape. A later ST may belong to an unrelated command.
      DCS_END.lastIndex = body
      if (DCS_END.test(input)) {
        const stop = DCS_END.lastIndex - 1
        const esc = input[stop] === ESC
        const st = esc && input[stop + 1] === '\\'
        if (st || input[stop] === '\x9c' || (esc && covered)) {
          endIndex = st ? stop + 1 : stop
          sharedEscape = esc && !st
          matches = isDcsRequest(input, body, recovery)
        } else if (!esc || stop + 1 < input.length) {
          endIndex = stop - 1
        }
      }
    } else {
      if (recovery?.resume && (input.charCodeAt(body - 1) < 32 || kind === '\x7f')) {
        hasEscControl = true
      }
      endIndex = candidateIndex
    }

    if (endIndex === -1) {
      const nextPending = boundedPending(input, candidateIndex)
      return {
        queries,
        hasEscControl,
        state: { pending: nextPending, pendingStartSeq: inputStartSeq + candidateIndex }
      }
    }
    // ESC dispatches the previous string and also begins the next one. A standalone replay needs ST.
    if (matches) {
      const sequence = input.slice(candidateIndex, endIndex + 1)
      const query: TerminalReplyQuerySequence = {
        data: sharedEscape ? `${sequence}\\` : sequence,
        startSeq: inputStartSeq + candidateIndex,
        endSeq: inputStartSeq + endIndex + (sharedEscape ? 0 : 1)
      }
      if (retained) {
        query.retained = retained
      }
      queries.push(query)
    }
    offset = sharedEscape ? endIndex : endIndex + 1
  }

  return { queries, hasEscControl, state: EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE }
}
