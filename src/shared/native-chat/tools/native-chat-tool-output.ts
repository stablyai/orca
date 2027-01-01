import type {
  AgentJournalBoundedPayload,
  AgentJournalItemBody
} from '../../agent-session/journal/agent-session-journal-types'
import { dropPartialSearchPreviewGrapheme } from '#shared/file-search/search-match-line-parts'
import {
  ANSI_INTRODUCER_PATTERN,
  CSI_SEQUENCE_PATTERN,
  ESCAPE_SEQUENCE_PATTERN
} from '../../terminal/protocol/escape/ansi-escape-sequences'
import { formatBytes } from '../../text/format-bytes'
import type { NativeChatToolResultBlock } from '../native-chat-types'
import { sliceTailAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import { MAX_TOOL_DETAIL_LENGTH, truncateToolDetail } from './native-chat-tool-summary'

export const NATIVE_CHAT_TOOL_OUTPUT_COPY = {
  partial: 'Showing {{shown}} of {{total}}.'
} as const

// Spinners return to the line start with column 1 or a huge move left instead of a carriage return.
// oxlint-disable-next-line no-control-regex -- ESC is the sequence being matched.
const CURSOR_TO_LINE_START = /\u001b\[(?:[01]?G|\d{3,}D)/g

// Frames of different rows can look like redraws of one row.
// oxlint-disable-next-line no-control-regex -- ESC and C1 CSI are the sequences being matched.
const MOVES_TO_OTHER_ROW = /(?:\u001b\[|\u009b)[\d;]*[ABEFHSTdfsu]|\u001b[78DEM]/

// Comparing frames in a larger text could hold up the window for longer than a frame.
const MAX_REDRAWN_OUTPUT = 256 * 1024
const MAX_PROGRESS_LINE = 300
// What changes between two frames: numbers with their units, rates, times, bars, spinners and padding.
const FRAME_PROGRESS =
  /\d[\d.]*(?:,\d[\d.]*)*(?:[kKMGT]?i?B(?:\/s)?|[kKMGT])?|B\/s|s\/it|it\/s|[\s.:?#*/\\-]|\p{S}/gu
// Plain numbers can be results. `curl` draws its meter with numbers alone, but in seven columns or more.
const ONLY_NUMBERS =
  /^\s*[-+\p{Sc}\p{Ps}"']*\d[\d.,:;\p{Pd}\p{Pe}"']*(?:\s+[-+\p{Sc}\p{Ps}"']*\d[\d.,:;\p{Pd}\p{Pe}"']*){0,5}\s*$/u

/** `next` says the same as `frame` but for its progress, so a terminal would only show `next`. */
function isRedrawnBy(frame: string, next: string): boolean {
  // Longer by more than a few digits: other text was printed right after the frame.
  if (
    frame.length > MAX_PROGRESS_LINE ||
    frame.length > next.length + 3 ||
    ONLY_NUMBERS.test(frame)
  ) {
    return false
  }
  const label = frame.replace(FRAME_PROGRESS, '')
  const sameWidth = frame.length === next.length || (frame.includes('%') && next.includes('%'))
  return (
    (sameWidth || /\p{L}{3}/u.test(label)) &&
    next
      .slice(0, 2 * MAX_PROGRESS_LINE)
      .replace(FRAME_PROGRESS, '')
      .startsWith(label)
  )
}

/** A line that redraws itself, such as a progress bar, keeps only its last frame. Other text before a
 *  carriage return stays on a line of its own: `curl` can print part of an answer there. */
function withoutRedrawnFrames(output: string): string {
  if (!output.includes('\r')) {
    return output
  }
  return output.replace(/(?<![^\n])[^\r\n]*\r(?!\n)[^\n]*/g, (line) => {
    const frames = line.split('\r').filter((frame) => frame.trim() !== '')
    return frames
      .filter(
        (frame, index) => index === frames.length - 1 || !isRedrawnBy(frame, frames[index + 1]!)
      )
      .join('\n')
  })
}

// Printable ASCII only, so a `…` cut marker inside a link address is never swallowed.
const SAFE_OSC8_SEQUENCE =
  // oxlint-disable-next-line no-control-regex -- OSC 8 wrappers use terminal control bytes.
  /(?:\u001b\]|\u009d)8;[\u0020-\u007e]{0,2048}(?:\u0007|\u001b\\|\u009c)/g

/** CSI, short escapes and one-line OSC 8 links only: an output cap can cut any other OSC/DCS string, which would then hide text up to a later terminator. */
function withoutEscapes(output: string): string {
  if (!ANSI_INTRODUCER_PATTERN.test(output)) {
    return output
  }
  return output
    .replace(SAFE_OSC8_SEQUENCE, '')
    .replace(CSI_SEQUENCE_PATTERN, '')
    .replace(ESCAPE_SEQUENCE_PATTERN, '')
}

export function nativeChatToolOutputText(output: string): string {
  return output.length > MAX_REDRAWN_OUTPUT || MOVES_TO_OTHER_ROW.test(output)
    ? withoutEscapes(output)
    : withoutRedrawnFrames(withoutEscapes(output.replace(CURSOR_TO_LINE_START, '\r')))
}

/** The full payload a tool row's detail read returns, if the item carries one. */
export function nativeChatToolFullPayload(
  body: AgentJournalItemBody | null | undefined
): AgentJournalBoundedPayload | null {
  if (body?.kind === 'tool-call') {
    return body.output ?? null
  }
  return body?.kind === 'diff' ? body.patch : null
}

/** The line that stands where a shortened output's rest is missing. */
export const NATIVE_CHAT_CUT_OUTPUT = /\n… \(\d+ bytes\)$/

// Why: imported CLI sessions cut long output with the journal's own marker, not the one above.
const IMPORTED_CUT_OUTPUT = /\n\[Orca: output truncated \u2014 \d+ bytes total, digest [0-9a-f]+\]$/

/** What a command's closed-up output shows: its end, or its start where only that is here. */
export function nativeChatCommandOutputPreview(output: string): { text: string; atEnd: boolean } {
  const atEnd = !NATIVE_CHAT_CUT_OUTPUT.test(output) && !IMPORTED_CUT_OUTPUT.test(output)
  return {
    atEnd,
    text:
      atEnd && output.length > MAX_TOOL_DETAIL_LENGTH
        ? `…${dropPartialSearchPreviewGrapheme(output, sliceTailAtCodeUnitLimit(output, MAX_TOOL_DETAIL_LENGTH))}`
        : truncateToolDetail(output)
  }
}

/** Host-held output always offers "Show full output"; inline output only while it is cut. */
export function isNativeChatToolOutputClipped(
  body: NativeChatToolResultBlock,
  view: { expanded: boolean; fullLoaded: boolean }
): boolean {
  return (
    !view.fullLoaded &&
    (body.fullOutputItemId !== undefined ||
      (!view.expanded && body.output.length > MAX_TOOL_DETAIL_LENGTH))
  )
}

/** A partial detail response keeps the original byte count; null when the payload is whole. */
export function nativeChatToolOutputPartialSizes(
  payload: AgentJournalBoundedPayload
): { shown: string; total: string } | null {
  return payload.truncated
    ? {
        shown: formatBytes(new TextEncoder().encode(payload.head).length),
        total: formatBytes(payload.byteLength)
      }
    : null
}
