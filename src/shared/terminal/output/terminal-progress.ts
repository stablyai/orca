/** OSC 9;4 (ConEmu) progress reports, as Windows Terminal, Ghostty and others read them. */
import { ownRetainedString } from '../../text/own-retained-string'
import { createTrailingMarkerPrefixFinder } from './trailing-marker-prefix'

export type TerminalProgress = {
  state: 'normal' | 'error' | 'indeterminate' | 'paused'
  /** 0-100; null when the program gave none. */
  percent: number | null
}

/** The program is still working; an error or a pause waits for the user instead. */
export function isTerminalProgressRunning(progress: TerminalProgress): boolean {
  return progress.state === 'normal' || progress.state === 'indeterminate'
}

const PROGRESS_PREFIX = '\x1b]9;4'
const findPrefixCarry = createTrailingMarkerPrefixFinder(PROGRESS_PREFIX)
// A real report is under 16 characters; anything longer is another OSC 9 payload.
const MAX_BODY_LENGTH = 32

type SequenceEnd = { index: number; length: number; cancelled?: true }

/** BEL or ST ends the report; CAN, SUB or any other ESC cancels it, as a VT parser does. */
function findSequenceEnd(data: string, from: number): SequenceEnd | 'incomplete' | 'too-long' {
  const limit = Math.min(data.length, from + MAX_BODY_LENGTH + 1)
  for (let index = from; index < limit; index += 1) {
    const code = data.charCodeAt(index)
    if (code === 0x07) {
      return { index, length: 1 }
    }
    if (code === 0x18 || code === 0x1a) {
      return { index, length: 1, cancelled: true }
    }
    if (code === 0x1b) {
      if (index + 1 === data.length) {
        return 'incomplete'
      }
      return data[index + 1] === '\\' ? { index, length: 2 } : { index, length: 0, cancelled: true }
    }
  }
  return data.length - from > MAX_BODY_LENGTH ? 'too-long' : 'incomplete'
}

function parsePercent(value: string | undefined): number | null {
  return value && /^\d+$/.test(value) ? Math.min(100, Number(value)) : null
}

/** `body` is what follows `9;4`. Null clears the progress; undefined is not a valid report. */
function parseProgressBody(body: string): TerminalProgress | null | undefined {
  if (body !== '' && !body.startsWith(';')) {
    return undefined
  }
  const [, state = '', percent] = body.split(';')
  switch (state) {
    case '':
    case '0':
      return null
    case '1':
      return { state: 'normal', percent: parsePercent(percent) ?? 0 }
    case '2':
      return { state: 'error', percent: parsePercent(percent) }
    case '3':
      return { state: 'indeterminate', percent: null }
    case '4':
      return { state: 'paused', percent: parsePercent(percent) }
    default:
      return undefined
  }
}

export function terminalProgressEqual(
  a: TerminalProgress | null | undefined,
  b: TerminalProgress | null | undefined
): boolean {
  return a === b || (!!a && !!b && a.state === b.state && a.percent === b.percent)
}

export type TerminalProgressScanner = {
  /** Feed one raw PTY chunk and where its last command finish ends (-1 for none). Returns the progress
   *  the chunk leaves: null when cleared, undefined when it says nothing. */
  scan: (data: string, commandFinishedEnd: number) => TerminalProgress | null | undefined
  /** Drop the cross-chunk carry (transport teardown / parser reset). */
  reset: () => void
}

export function createTerminalProgressScanner(): TerminalProgressScanner {
  let carry = ''
  return {
    scan(data, commandFinishedEnd) {
      // A program killed mid-report never clears its progress; its shell's finish mark does.
      let latest: TerminalProgress | null | undefined = commandFinishedEnd >= 0 ? null : undefined
      const combined = carry + data
      const combinedStart = -carry.length
      carry = ''
      let offset = 0
      while (offset < combined.length) {
        const start = combined.indexOf(PROGRESS_PREFIX, offset)
        if (start === -1) {
          carry = findPrefixCarry(combined.slice(offset))
          break
        }
        const bodyStart = start + PROGRESS_PREFIX.length
        const end = findSequenceEnd(combined, bodyStart)
        if (end === 'incomplete') {
          carry = ownRetainedString(combined.slice(start))
          break
        }
        if (end === 'too-long') {
          offset = bodyStart
          continue
        }
        offset = end.index + end.length
        if (end.cancelled || combinedStart + offset <= commandFinishedEnd) {
          continue
        }
        const progress = parseProgressBody(combined.slice(bodyStart, end.index))
        if (progress !== undefined) {
          latest = progress
        }
      }
      return latest
    },
    reset() {
      carry = ''
    }
  }
}
