import {
  SETUP_COMPLETE_MESSAGE,
  SETUP_FAILED_MESSAGE_PREFIX,
  SETUP_WAIT_MESSAGE,
  SETUP_WAIT_TIMEOUT_MESSAGE
} from '../../agent-launch/startup/setup-agent-sequencing'
import { extractPartialEscapeTail } from '../protocol/escape/terminal-partial-escape-tail'
import { createTerminalGitHubPRLinkDetector } from '../links/terminal-github-pr-link-detector'

export const CODEX_BACKFILL_TIMEOUT_SIGNATURE = 'timed out waiting for state db backfill'

/** Text that the app acts on when a program prints it. */
const APP_PHRASES = [
  CODEX_BACKFILL_TIMEOUT_SIGNATURE,
  SETUP_WAIT_MESSAGE,
  SETUP_COMPLETE_MESSAGE,
  SETUP_FAILED_MESSAGE_PREFIX,
  SETUP_WAIT_TIMEOUT_MESSAGE
].map((phrase) => ({ phrase, pattern: new RegExp(phrase.replace(/[.()]/g, '\\$&'), 'gi') }))
const MAYBE_PHRASE = /setup|state db/i
const PHRASE_CARRY = Math.max(...APP_PHRASES.map(({ phrase }) => phrase.length)) - 1

/** Ends whatever sequence the image ended in, for terminals and for scanners that ignore CAN. */
export const LEAVE_SEQUENCE = `\x18\x1b^\x1b\\`
/** Enough of the output after an image to finish a link or phrase that the image splits. */
export const SPLIT_TEXT_CHARS = 2_100
// Larger than any clipboard write the app accepts.
const MAX_PENDING_CHARS = 192 * 1024
const IGNORED_OSC = '\x1b]x;'
const ST = '\x1b\\'
/* eslint-disable no-control-regex -- terminal control sequences */
const START = /[\x07\x1b\x90\x98\x9b\x9d-\x9f]/g
const STRING_END = /[\x07\x18\x1a\x1b\x9c]/g
const WORD_END = /[\s\x00-\x1f\x7f-\x9f]/
const STYLING = /\x1b\[[0-9;:]*m|\r/g
// A snapshot has the links, and inline images would be drawn twice.
const DRAWING_OSC = /^(?:8;|1337;(?:File|MultipartFile|FilePart|FileEnd))/
// Queries have their own replay, which reaches only the viewer that owns the reply.
const OSC_QUERY = /^0*(?:4|1\d|52|7501);(?:[^]*;)?\s*\?\s*(?:;|$)/
// Bracketed paste and meta keys show that a program is ready; 2031 asks for theme changes.
const SIGNAL_MODES = new Set(['1034', '2004', '2031'])

/**
 * Finds what a program sent besides screen contents, in output that a snapshot already shows: bells, titles,
 * clipboard writes, folders, shell marks, status records, colors, some modes and text the app acts on.
 */
export class CoveredOutputSignals {
  private readonly detectLinks = createTerminalGitHubPRLinkDetector()
  private recentText = ''
  /** How much of `recentText` came before the output that the viewer gets itself. */
  private coveredText = 0
  /** The last word of the image, which can be the start of a link. */
  private openWord = ''
  private heldText = ''

  /**
   * @param pending the unfinished sequence that the output before this ended in
   * @param text the end of that output
   */
  constructor(
    private pending = '',
    text = ''
  ) {
    if (pending === '\x1b') {
      // This can be the first half of a string's end.
      this.pending = extractPartialEscapeTail(text.slice(0, -1)) + pending
    }
    this.readText(text)
  }

  get isInSequence(): boolean {
    return this.pending !== ''
  }

  /** The unfinished sequence that the output read so far ends in, or '' when only a part of it is known. */
  get openSequence(): string {
    return this.pending.startsWith(IGNORED_OSC) || /^\x1b[PX^_]/.test(this.pending)
      ? ''
      : this.pending
  }

  /** Returns the signals in `data`, as whole sequences that draw nothing. */
  read(data: string): string {
    // An agent that is ready before the line "starting agent" counts as the shell, so keep that order.
    const parts = MAYBE_PHRASE.test(this.recentText + data) ? data.split(/(?<=\n)/) : [data]
    return parts.map((part) => this.scan(part) + this.readText(part)).join('')
  }

  private scan(data: string): string {
    const input = this.pending + data
    this.pending = ''
    let signals = ''
    let offset = 0
    while (offset < input.length) {
      START.lastIndex = offset
      const start = START.exec(input)?.index
      if (start === undefined) {
        break
      }
      if (input[start] === '\x07') {
        signals += '\x07'
        offset = start + 1
        continue
      }
      const isEsc = input[start] === '\x1b'
      if (isEsc && start + 1 === input.length) {
        this.pending = '\x1b'
        break
      }
      const kind = isEsc ? input[start + 1]! : String.fromCharCode(input.charCodeAt(start) - 0x40)
      const body = start + (isEsc ? 2 : 1)
      if (kind === '[') {
        const end = findCsiEnd(input, body)
        if (end === input.length) {
          this.pending = input.slice(start)
          break
        }
        const final = input[end]!
        // Colors and cursor moves are most of what programs print, so do not copy them.
        if (final === 'h' || final === 'l' || final === 'p') {
          signals += modeSignals(input.slice(body, end), final)
        }
        for (let at = body; at < end; at += 1) {
          signals += input[at] === '\x07' ? '\x07' : ''
        }
        offset = final === '\x1b' ? end : end + 1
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
        if (isOsc && !end.isCancelled && !DRAWING_OSC.test(text) && !OSC_QUERY.test(text)) {
          signals += `\x1b]${text}${input[end.index] === '\x07' ? '\x07' : ST}`
        }
        offset = end.next
      } else {
        // A full reset would clear the image, so send only what else it does.
        signals += isEsc && kind === 'c' ? `\x1b[?2004l\x1b]7501;state=clear${ST}` : ''
        // A control inside an escape still executes.
        offset = kind < ' ' ? start + 1 : body
      }
    }
    return signals
  }

  /** Finds text the app acts on that began in the image and that `data`, output after the image, ends. */
  readSplitText(data: string): string {
    if (this.openWord) {
      const wordEnd = data.search(WORD_END)
      this.openWord += wordEnd === -1 ? data : data.slice(0, wordEnd + 1)
    }
    const isWordEnded = WORD_END.test(this.openWord)
    const links = isWordEnded ? createTerminalGitHubPRLinkDetector()(this.openWord) : []
    this.openWord = isWordEnded || this.openWord.length > SPLIT_TEXT_CHARS ? '' : this.openWord
    const signals =
      this.heldText +
      links.map(({ url }) => privacyMessage(url)).join('') +
      this.readPhrases(data, true)
    // Between the blocks of one sequence they would break it.
    this.heldText = this.pending ? signals : ''
    const isHeld = this.pending !== ''
    this.scan(data)
    return isHeld ? '' : signals
  }

  private readText(data: string): string {
    const word = data.slice(openWordStart(data))
    // Text inside a sequence is no text.
    this.openWord = this.pending
      ? ''
      : `${word === data ? this.openWord : ''}${word}`.slice(-SPLIT_TEXT_CHARS)
    const links = this.detectLinks(data).map(({ url }) => privacyMessage(url))
    return links.join('') + this.readPhrases(data, false)
  }

  private readPhrases(data: string, afterImage: boolean): string {
    const carried = this.recentText.length
    const text = this.recentText + data.replace(STYLING, '')
    this.coveredText = afterImage ? this.coveredText : text.length
    const found: { phrase: string; at: number }[] = []
    for (const { phrase, pattern } of APP_PHRASES) {
      for (const { index } of text.matchAll(pattern)) {
        if (index + phrase.length > carried && index < this.coveredText) {
          found.push({ phrase, at: index })
        }
      }
    }
    this.recentText = text.slice(-PHRASE_CARRY)
    this.coveredText -= text.length - this.recentText.length
    return found
      .sort((a, b) => a.at - b.at)
      .map(({ phrase }) => privacyMessage(phrase))
      .join('')
  }
}

/** Text that terminals do not draw. */
function privacyMessage(text: string): string {
  return `\x1b^${text}${ST}`
}

/** Where the word that `data` ends in starts; a regex takes quadratic time on long words. */
function openWordStart(data: string): number {
  let start = data.length
  while (start > 0) {
    const code = data.charCodeAt(start - 1)
    if (code <= 0x20 || (code >= 0x7f && code <= 0xa0)) {
      break
    }
    start -= 1
  }
  return start
}

function openOsc(body: string): string {
  if (DRAWING_OSC.test(body) || body.length > MAX_PENDING_CHARS) {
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
  while (match?.[0] === '\x07' && !isOsc) {
    match = STRING_END.exec(input)
  }
  if (!match || (match[0] === '\x1b' && match.index + 1 === input.length)) {
    return null
  }
  const { index } = match
  const isEsc = match[0] === '\x1b'
  return {
    index,
    // Any other escape ends the string and starts the next sequence.
    next: isEsc ? (input[index + 1] === '\\' ? index + 2 : index) : index + 1,
    isCancelled: match[0] === '\x18' || match[0] === '\x1a'
  }
}

/** The index of the final byte, or of the control that cancels the sequence; the length when neither came yet. */
function findCsiEnd(input: string, body: number): number {
  let end = body
  while (end < input.length) {
    const code = input.charCodeAt(end)
    if ((code >= 0x40 && code <= 0x7e) || code === 0x18 || code === 0x1a || code === 0x1b) {
      break
    }
    end += 1
  }
  return end
}

function modeSignals(sequence: string, final: string): string {
  if (final === 'p') {
    return sequence === '!' ? '\x1b[?2004l' : ''
  }
  const modes = sequence.startsWith('?') ? sequence.slice(1).split(';') : []
  return modes
    .filter((mode) => SIGNAL_MODES.has(mode))
    .map((mode) => `\x1b[?${mode}${final}`)
    .join('')
}
