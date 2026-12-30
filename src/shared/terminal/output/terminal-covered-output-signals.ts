import { ownRetainedString } from '../../text/own-retained-string'

/** Ends whatever sequence the image ended in, for terminals and for scanners that ignore CAN. */
export const LEAVE_SEQUENCE = `\x18\x1b^\x1b\\`
// Larger than any clipboard write the app accepts.
const MAX_PENDING_CHARS = 192 * 1024
// As JSON a control character takes six bytes, and no frame may outgrow a viewer's window. Clipboard text takes one.
const MAX_ESCAPED_CHARS = 48 * 1024
const MAX_PENDING_CSI_CHARS = 4096
const GROWS_AS_JSON = /[^ !#-[\]-~]/
const IGNORED_OSC = '\x1b]x;'
const IGNORED_CSI = '\x1b[0<'
const ST = '\x1b\\'
/* eslint-disable no-control-regex -- terminal control sequences */
const START = /[\x07\x1b\x90\x98\x9b\x9d-\x9f]/g
// They execute inside an escape, which goes on after them.
const CONTROL_IN_ESCAPE = /[\x00-\x17\x19\x1c-\x1f\x7f]/
// An 8-bit control ends everything; most start something new.
const C1 = /[\x80-\x9f]/
const STRING_END = /[\x07\x18\x1a\x1b\x80-\x9f]/g
const MAY_END_STRING = /[\x07\x18\x1a\x1b\x80-\x9f]/
// By then its number is known.
const LONG_OSC_CHARS = 256
// The app reads titles and status records itself, and there an 8-bit control is part of the text.
const TEXT_OSC = /^0*(?:[0-2]|9999);/
const IGNORED_IN_OSC = /[\x00-\x06\x08-\x17\x19\x1c-\x1f]/g
const EXECUTED_IN_CSI = /[\x00-\x17\x19\x1c-\x1f\x7f]/g
// A snapshot has the links, and inline images would be drawn twice.
const DRAWING_OSC = /^0*(?:8;|1337;(?:File|MultipartFile|FilePart|FileEnd))/
// Queries have their own replay, which reaches only the viewer that owns the reply.
const OSC_QUERY = /^0*(?:4|1\d|52|7501);(?:[^]*;)?\s*\?\s*(?:;|$)/
// Bracketed paste and meta keys show that a program is ready; 2031 asks for theme changes.
const SIGNAL_MODES = new Set(['1034', '2004', '2031'])
const RESET_MODES = '\x1b[?2004l\x1b[?2031l'

/**
 * Finds what a program sent besides screen contents, in output that a snapshot already shows: bells, titles,
 * clipboard writes, folders, shell marks, status records, colors and some modes. Text the app acts on is not
 * among them; its detectors read the output itself.
 */
export class CoveredOutputSignals {
  /** @param pending the unfinished sequence that the output before this ended in */
  constructor(private pending = '') {}

  // The rest of a long string that is still open. Joining it for every block would take quadratic time.
  private more: string[] = []
  private moreChars = 0

  /** Reads on from the same place, apart from this one. */
  fork(): CoveredOutputSignals {
    return new CoveredOutputSignals(this.joinPending())
  }

  private joinPending(): string {
    if (this.more.length > 0) {
      this.pending += this.more.join('')
      this.more = []
      this.moreChars = 0
    }
    return this.pending
  }

  private continuesLongString(data: string): boolean {
    const { pending } = this
    if (
      pending.length < LONG_OSC_CHARS ||
      !pending.startsWith('\x1b]') ||
      (this.more.length === 0 && pending.endsWith('\x1b')) ||
      MAY_END_STRING.test(data)
    ) {
      return false
    }
    this.moreChars += data.length
    if (pending.length + this.moreChars > MAX_PENDING_CHARS) {
      this.pending = IGNORED_OSC
      this.more = []
      this.moreChars = 0
    } else {
      this.more.push(ownRetainedString(data))
    }
    return true
  }

  get isInLongString(): boolean {
    return this.pending.length >= LONG_OSC_CHARS
  }

  get isInSequence(): boolean {
    return this.pending !== ''
  }

  /** The unfinished sequence that the output read so far ends in, or '' when only a part of it is known. */
  get openSequence(): string {
    const pending = this.joinPending()
    return pending.startsWith(IGNORED_OSC) || /^\x1b[PX^_]|[\x80-\x9f]/.test(pending) ? '' : pending
  }

  /** Like `openSequence`; what is not known is replaced by a string that swallows the rest of it. */
  get resumeSequence(): string {
    const pending = this.joinPending()
    if (/^\x1b[PX^_]/.test(pending)) {
      return `\x1b^${pending.endsWith('\x1b') ? '\x1b' : ''}`
    }
    return C1.test(pending) ? '' : pending
  }

  /** Returns the signals in `data`, as whole sequences that draw nothing. The app rings once for a block, so one bell does. */
  read(data: string): string {
    if (this.continuesLongString(data)) {
      return ''
    }
    const input = this.joinPending() + data
    this.pending = ''
    let signals = ''
    let hasBell = false
    let offset = 0
    const ring = (): void => {
      signals += hasBell ? '' : '\x07'
      hasBell = true
    }
    while (offset < input.length) {
      START.lastIndex = offset
      const start = START.exec(input)?.index
      if (start === undefined) {
        break
      }
      if (input[start] === '\x07') {
        ring()
        offset = start + 1
        continue
      }
      const isEsc = input[start] === '\x1b'
      let body = start + 1
      while (isEsc && body < input.length && CONTROL_IN_ESCAPE.test(input[body]!)) {
        if (input[body] === '\x07') {
          ring()
        }
        body += 1
      }
      if (isEsc && body === input.length) {
        this.pending = '\x1b'
        break
      }
      const kind = isEsc ? input[body]! : String.fromCharCode(input.charCodeAt(start) - 0x40)
      body += isEsc ? 1 : 0
      if (kind === '[') {
        const end = findCsiEnd(input, body)
        if (end === input.length) {
          const isTooLong = end - body > MAX_PENDING_CSI_CHARS
          if (isTooLong && input.includes('\x07', body)) {
            ring()
          }
          this.pending = isTooLong ? IGNORED_CSI : `\x1b[${input.slice(body)}`
          break
        }
        const final = input[end]!
        // Colors and cursor moves are most of what programs print, so do not copy them.
        if (final === 'h' || final === 'l' || final === 'p') {
          signals += modeSignals(input.slice(body, end), final)
        }
        for (let at = body; at < end; at += 1) {
          if (input[at] === '\x07') {
            ring()
          }
        }
        offset = final === '\x1b' || C1.test(final) ? end : end + 1
      } else if (kind === ']' || 'PX^_'.includes(kind)) {
        const isOsc = kind === ']'
        const end = findStringEnd(input, body, isOsc)
        if (end === null) {
          this.pending = isOsc
            ? openOsc(input.slice(body))
            : `\x1b${kind}${input.endsWith('\x1b') ? '\x1b' : ''}`
          break
        }
        const text = input.slice(body, end.index)
        if (
          isOsc &&
          !end.isCancelled &&
          !isTooLarge(text) &&
          !isDrawing(text) &&
          !text.startsWith('x;') &&
          !OSC_QUERY.test(text.replace(IGNORED_IN_OSC, ''))
        ) {
          signals += `\x1b]${C1.test(text) ? text.replace(/[\x80-\x9f]/g, '') : text}${input[end.index] === '\x07' ? '\x07' : ST}`
        }
        offset = end.next
      } else {
        // A full reset would clear the image, so send only what else it does.
        signals += isEsc && kind === 'c' ? `${RESET_MODES}\x1b]7501;state=clear${ST}` : ''
        offset = kind < ' ' || C1.test(kind) ? body - 1 : body
      }
    }
    // A slice would keep the whole block alive.
    this.pending = ownRetainedString(this.pending)
    return signals
  }
}

function isTooLarge(osc: string): boolean {
  return (
    osc.length > MAX_PENDING_CHARS || (osc.length > MAX_ESCAPED_CHARS && GROWS_AS_JSON.test(osc))
  )
}

function isDrawing(osc: string): boolean {
  return DRAWING_OSC.test(osc.slice(0, 64).replace(IGNORED_IN_OSC, ''))
}

function openOsc(body: string): string {
  if (isDrawing(body) || isTooLarge(body)) {
    return body.endsWith('\x1b') ? `${IGNORED_OSC}\x1b` : IGNORED_OSC
  }
  return `\x1b]${body}`
}

function findStringEnd(
  input: string,
  body: number,
  isOsc: boolean
): { index: number; next: number; isCancelled: boolean } | null {
  STRING_END.lastIndex = body
  let match = STRING_END.exec(input)
  const isText = isOsc && TEXT_OSC.test(input.slice(body, body + 16))
  while (match && ((match[0] === '\x07' && !isOsc) || (isText && isC1Text(match[0])))) {
    match = STRING_END.exec(input)
  }
  if (!match || (match[0] === '\x1b' && match.index + 1 === input.length)) {
    return null
  }
  const { index } = match
  const isEsc = match[0] === '\x1b'
  const isC1 = isC1Text(match[0])
  return {
    index,
    // Any other escape ends the string and starts the next sequence.
    next: isEsc ? (input[index + 1] === '\\' ? index + 2 : index) : isC1 ? index : index + 1,
    isCancelled: isC1 || match[0] === '\x18' || match[0] === '\x1a'
  }
}

/** Any 8-bit control but the string's own end. */
function isC1Text(end: string): boolean {
  return end !== '\x9c' && C1.test(end)
}

/** The index of the final byte, or of the control that ends the sequence; the length when neither came yet. */
function findCsiEnd(input: string, body: number): number {
  let end = body
  while (end < input.length) {
    const code = input.charCodeAt(end)
    if (
      (code >= 0x40 && code <= 0x7e) ||
      code === 0x18 ||
      code === 0x1a ||
      code === 0x1b ||
      (code >= 0x80 && code <= 0x9f)
    ) {
      break
    }
    end += 1
  }
  return end
}

function modeSignals(params: string, final: string): string {
  const sequence = params.replace(EXECUTED_IN_CSI, '')
  if (final === 'p') {
    return sequence === '!' ? RESET_MODES : ''
  }
  const modes = sequence.startsWith('?') ? sequence.slice(1).split(';') : []
  return modes
    .map((mode) => mode.replace(/^0+(?=\d)/, ''))
    .filter((mode) => SIGNAL_MODES.has(mode))
    .map((mode) => `\x1b[?${mode}${final}`)
    .join('')
}
