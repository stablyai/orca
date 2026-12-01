import type { TerminalExitCause } from '../lifecycle/terminal-exit-cause'
import { ownRetainedString } from '../../../text/own-retained-string'
import { stripAnsiEscapeSequences } from '../../protocol/escape/ansi-escape-sequences'
import {
  clampUtf8TextTail,
  getUtf8ByteLengthForCodePoint,
  readUtf8CodePointAt
} from '../../../text/utf8-byte-limits'

/** The phone's snapshot policy: the final viewport plus up to this many history rows. */
export const COMPLETED_OUTPUT_SCROLLBACK_ROWS = 1000
/** The whole payload, metadata included, as JSON on the wire (the phone's 512 KiB snapshot budget). */
export const COMPLETED_OUTPUT_BYTE_BUDGET = 512 * 1024
const METADATA_BYTE_ALLOWANCE = 256

/** A program pane's last screen, kept after its process ended. */
export type TerminalCompletedOutput = {
  data: string
  cols: number
  rows: number
  /** Earlier output was dropped to fit; shown to the viewer. */
  truncated: boolean
}

/** How a finished program ended: the code only where the host vouched for an exit status. */
export type CompletedProgramExit = { exitCode: number | null; exitCause: TerminalExitCause }

/** A finished program pane's kept screen and how its process ended. */
export type CompletedProgramOutput = TerminalCompletedOutput & CompletedProgramExit

export function completedProgramExit(cause: TerminalExitCause): CompletedProgramExit {
  return { exitCode: cause.kind === 'exited' ? cause.exitCode : null, exitCause: cause }
}

export type CompletedOutputScreen = {
  data: string
  cols: number
  rows: number
  truncated?: boolean
}

/** UTF-8 bytes of `text` once JSON-escaped, counted without building the escaped copy. */
export function jsonEscapedUtf8ByteLength(text: string): number {
  let bytes = 2
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index)
    if (unit === 0x22 || unit === 0x5c) {
      bytes += 2
    } else if (unit < 0x20) {
      bytes +=
        unit === 0x08 || unit === 0x09 || unit === 0x0a || unit === 0x0c || unit === 0x0d ? 2 : 6
    } else {
      const codePoint = readUtf8CodePointAt(text, index)
      // JSON escapes a lone surrogate as \uXXXX.
      bytes +=
        codePoint >= 0xd800 && codePoint <= 0xdfff ? 6 : getUtf8ByteLengthForCodePoint(codePoint)
      if (codePoint > 0xffff) {
        index += 1
      }
    }
  }
  return bytes
}

function fits(text: string): boolean {
  return jsonEscapedUtf8ByteLength(text) + METADATA_BYTE_ALLOWANCE <= COMPLETED_OUTPUT_BYTE_BUDGET
}

/** Fewer history rows first, cut on the serializer's own boundaries; a viewport that still doesn't
 *  fit keeps its newest text. Never empty when the screen had text. */
export async function fitCompletedOutput(
  read: (
    scrollbackRows: number
  ) => CompletedOutputScreen | null | Promise<CompletedOutputScreen | null>,
  dropped = false
): Promise<TerminalCompletedOutput | null> {
  let rows = COMPLETED_OUTPUT_SCROLLBACK_ROWS
  let screen = await read(rows)
  if (!screen) {
    return null
  }
  let truncated = dropped || screen.truncated === true
  while (!fits(screen.data) && rows > 0) {
    rows = Math.floor(rows / 2)
    const smaller = await read(rows)
    if (!smaller) {
      break
    }
    screen = smaller
    truncated = true
  }
  if (fits(screen.data)) {
    return { ...screen, truncated }
  }
  // Escapes can triple a plain line's size; the plain tail at a code-point boundary always fits.
  let text = stripAnsiEscapeSequences(screen.data)
  let budget = COMPLETED_OUTPUT_BYTE_BUDGET / 6 - METADATA_BYTE_ALLOWANCE
  text = clampUtf8TextTail(text, budget).text
  while (!fits(text) && budget > 1) {
    budget = Math.floor(budget / 2)
    text = clampUtf8TextTail(text, budget).text
  }
  // Retained after exit: own the tail so it doesn't pin the whole screen's string.
  return { data: ownRetainedString(text), cols: screen.cols, rows: screen.rows, truncated: true }
}
