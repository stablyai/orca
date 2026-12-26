import type {
  AgentJournalBoundedPayload,
  AgentJournalItemBody
} from '../../agent-session/journal/agent-session-journal-types'
import {
  ANSI_INTRODUCER_PATTERN,
  CSI_SEQUENCE_PATTERN,
  ESCAPE_SEQUENCE_PATTERN
} from '../../terminal/protocol/escape/ansi-escape-sequences'
import { formatBytes } from '../../text/format-bytes'
import type { NativeChatToolResultBlock } from '../native-chat-types'
import { MAX_TOOL_DETAIL_LENGTH } from './native-chat-tool-summary'

export const NATIVE_CHAT_TOOL_OUTPUT_COPY = {
  partial: 'Showing {{shown}} of {{total}}.'
} as const

/** CSI and short escapes only: an output cap can cut an OSC/DCS string, which would then hide text up to a later terminator. */
export function nativeChatToolOutputText(output: string): string {
  return ANSI_INTRODUCER_PATTERN.test(output)
    ? output.replace(CSI_SEQUENCE_PATTERN, '').replace(ESCAPE_SEQUENCE_PATTERN, '')
    : output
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
