// An ACP call's completion can repeat each file it changed as a `diff` item of its own, which
// renders as a Diff row beside the call's. Readers count the pair once, so saved journals and
// rows from any host version agree.

import { parseAgentJournalItemKey } from '../../agent-session/journal/agent-session-journal-item-key'
import { spelledProviderTimelineItemKey } from '../../agent-session/journal/provider-timeline-item-key'
import type { NativeChatBlock, NativeChatToolCallBlock } from '../native-chat-types'
import { nativeChatToolCategory } from './native-chat-tool-icon'

/** The provider key of the `diff` item repeating `path` from the call `toolCallId`. */
export function acpCompanionDiffKey(toolCallId: string, path: string): string {
  return `diff:${JSON.stringify([toolCallId, path])}`
}

const ENCODED_KEY_PREFIX = encodeURIComponent('diff:["')
/** Ends the call id: every quote inside its JSON string is escaped. */
const ENCODED_CALL_ID_END = encodeURIComponent('","')
const ENCODED_QUOTE_LENGTH = encodeURIComponent('"').length

const owners = new WeakMap<NativeChatToolCallBlock, string | null>()

/** The call a Diff row repeats, read from the row id (the journal item key). */
export function companionDiffCallId(block: NativeChatToolCallBlock): string | null {
  if (block.name !== 'Diff' || block.callId === undefined) {
    return null
  }
  let owner = owners.get(block)
  if (owner === undefined) {
    owner = readCompanionDiffCallId(block.callId)
    owners.set(block, owner)
  }
  return owner
}

/** The calls whose change a Diff row among `blocks` repeats. */
export function callsWithDiffRow(blocks: readonly NativeChatBlock[]): ReadonlySet<NativeChatBlock> {
  const calls = blocks.filter((block) => block.type === 'tool-call')
  const owners = new Set(calls.map(companionDiffCallId))
  return new Set(calls.filter(({ callId }) => callId !== undefined && owners.has(callId)))
}

/** The owning tool call id of an ACP companion diff journal item id, or null for any other row. */
export function companionDiffCallIdForItemId(itemId: string): string | null {
  return readCompanionDiffCallId(itemId)
}

function readCompanionDiffCallId(itemId: string): string | null {
  const identity = parseAgentJournalItemKey(itemId)
  const key =
    identity?.provider === 'legacy' ? spelledProviderTimelineItemKey(identity.recordId) : null
  if (!key?.startsWith(ENCODED_KEY_PREFIX)) {
    return null
  }
  // A long key keeps only a head before its digest, cut after the call id that leads it.
  const idEnd = key.indexOf(ENCODED_CALL_ID_END, ENCODED_KEY_PREFIX.length)
  if (idEnd === -1) {
    return null
  }
  try {
    const callId: unknown = JSON.parse(
      decodeURIComponent(
        key.slice(ENCODED_KEY_PREFIX.length - ENCODED_QUOTE_LENGTH, idEnd + ENCODED_QUOTE_LENGTH)
      )
    )
    return typeof callId === 'string' ? callId : null
  } catch {
    return null
  }
}

/** The calls a run's header counts: a Diff row repeating an edit call in the run is that edit. */
export function withoutCompanionDiffs(
  calls: readonly NativeChatToolCallBlock[]
): readonly NativeChatToolCallBlock[] {
  if (!calls.some((call) => companionDiffCallId(call) !== null)) {
    return calls
  }
  const edits = new Set(
    calls.flatMap((call) =>
      call.callId !== undefined &&
      nativeChatToolCategory(call.name, call.mcpIdentity, call.input) === 'fileChange'
        ? [call.callId]
        : []
    )
  )
  return calls.filter((call) => {
    const owner = companionDiffCallId(call)
    return owner === null || !edits.has(owner)
  })
}
