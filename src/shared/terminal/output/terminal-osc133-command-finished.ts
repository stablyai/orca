/** Share split-prefix, BEL/ST and best-effort exit semantics across main local/SSH facts and renderer remote-runtime/kill-switch scans. */

import { ownRetainedString } from '../../text/own-retained-string'
import { createTrailingMarkerPrefixFinder } from './trailing-marker-prefix'

type OscTerminator = {
  index: number
  /** 0 when an ESC other than ST cancels the sequence, as a VT parser does. */
  length: number
}

const OSC_133_PREFIX = '\x1b]133;'
const findPrefixCarry = createTrailingMarkerPrefixFinder(OSC_133_PREFIX)
const MAX_OSC_CARRY_LENGTH = 4096

/** One forward pass to the first BEL or ESC: a burst of markers is scanned once, whatever ends them. */
function findOscTerminator(data: string, startIndex: number): OscTerminator | null {
  for (let index = startIndex; index < data.length; index += 1) {
    const code = data.charCodeAt(index)
    if (code === 0x07) {
      return { index, length: 1 }
    }
    if (code === 0x1b) {
      if (index + 1 === data.length) {
        return null
      }
      return { index, length: data[index + 1] === '\\' ? 2 : 0 }
    }
  }
  return null
}

function parseBestEffortExitCode(value: string | undefined): number | null {
  if (!value) {
    return null
  }
  const parsed = Number.parseInt(value, 10)
  return Number.isNaN(parsed) ? null : parsed
}

// One terminal row with its styling and links fits well inside this; longer output is no marked row.
const MAX_MARKED_ROW_SPAN = 16 * 1024

/** OMP marks a user message entering scrollback as a zone it closes in the same write: A <row> B C D;0 (#10923),
 * or A B <row> C D;0 since 19.3. A shell's B follows prompt text, and its C follows the typed line's line break.
 * adjacentMarkers holds the preceding markers as withOsc133Output keeps them. */
export function closesAppOsc133Zone(adjacentMarkers: string, payload: string): boolean {
  return adjacentMarkers.endsWith('BC') && (payload === 'D;0' || payload.startsWith('D;0;'))
}

/** Other output breaks marker adjacency, except one row without a line break inside an app's open A B zone. */
export function withOsc133Output(
  adjacentMarkers: string,
  data: string,
  start: number,
  end: number
): string {
  if (adjacentMarkers !== 'AB' || end - start > MAX_MARKED_ROW_SPAN) {
    return ''
  }
  if (start < 0 || end < 0) {
    const span = data.slice(start, end)
    return span.includes('\n') || span.includes('\r') ? '' : 'AB'
  }
  const len = data.length
  if (end >= len) {
    return data.includes('\n', start) || data.includes('\r', start) ? '' : 'AB'
  }
  // Bounded scan prevents O(N^2) work when scanning short spans inside a large newline-free chunk.
  for (let i = start; i < end; i++) {
    const ch = data.charCodeAt(i)
    if (ch === 0x0a || ch === 0x0d) {
      return ''
    }
  }
  return 'AB'
}

export type Osc133CommandFinishedScanner = {
  /** Feed one raw PTY chunk; fires once per complete OSC 133;D sequence and returns where the chunk's last one ends, or -1. */
  scan: (data: string) => number
  /** Drop the cross-chunk carry (transport teardown / parser reset). */
  reset: () => void
}

export function createOsc133CommandFinishedScanner(
  onCommandFinished: (bestEffortExitCode: number | null) => void,
  /** OSC 133;C marks command start; endInChunk points just past the sequence, where command output begins. */
  onCommandStarted?: (endInChunk: number) => void
): Osc133CommandFinishedScanner {
  let carry = ''
  // OSC 133 markers seen back to back since the last other output, e.g. 'BC'.
  let adjacentMarkers = ''
  let lastFinishEnd = -1

  const noteOutput = (data: string, start: number, end: number): void => {
    adjacentMarkers = withOsc133Output(adjacentMarkers, data, start, end)
  }

  const handleOsc133 = (payload: string, endInChunk: number): void => {
    const [sequence, exitCode] = payload.split(';')
    // Why: read as the command's exit, that `D` retired a live agent's status.
    const closesAppZone = closesAppOsc133Zone(adjacentMarkers, payload)
    adjacentMarkers = (adjacentMarkers + sequence.slice(0, 1)).slice(-2)
    if (closesAppZone) {
      return
    }
    if (sequence === 'C') {
      onCommandStarted?.(endInChunk)
      return
    }
    if (sequence === 'D') {
      lastFinishEnd = endInChunk
      onCommandFinished(parseBestEffortExitCode(exitCode))
    }
  }

  const scan = (data: string): number => {
    lastFinishEnd = -1
    const combined = carry + data
    // `combined` starts at this index in `data`; negative while it still holds the carry.
    const combinedStartInChunk = -carry.length
    carry = ''
    let offset = 0

    while (offset < combined.length) {
      const start = combined.indexOf(OSC_133_PREFIX, offset)
      if (start === -1) {
        const rest = combined.slice(offset)
        carry = findPrefixCarry(rest)
        if (carry.length < rest.length) {
          noteOutput(rest, 0, rest.length - carry.length)
        }
        break
      }
      if (start > offset) {
        noteOutput(combined, offset, start)
      }

      const payloadStart = start + OSC_133_PREFIX.length
      const terminator = findOscTerminator(combined, payloadStart)
      if (!terminator) {
        carry = combined.slice(start)
        if (carry.length > MAX_OSC_CARRY_LENGTH) {
          carry = carry.slice(carry.length - MAX_OSC_CARRY_LENGTH)
        }
        carry = ownRetainedString(carry)
        break
      }

      if (terminator.length === 0) {
        // A cancelled sequence is no marker, and breaks marker adjacency; its ESC may start the next one.
        adjacentMarkers = ''
        offset = terminator.index
        continue
      }
      const sequenceEnd = terminator.index + terminator.length
      handleOsc133(
        combined.slice(payloadStart, terminator.index),
        combinedStartInChunk + sequenceEnd
      )
      offset = sequenceEnd
    }
    return lastFinishEnd
  }

  return {
    scan,
    reset() {
      carry = ''
      adjacentMarkers = ''
    }
  }
}
