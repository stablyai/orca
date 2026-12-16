// Keep every retry in the journal: hide root retries shown on the live line, and collapse the rest per agent run.

import type { AgentJournalRenderItem } from '../../../agent-session/journal/agent-session-journal-types'
import {
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '../../../agent-session/journal/agent-session-journal-item-key'
import { structuredAgentSessionStartFailureRowIdentity } from '../../../agent-session/failures/structured-agent-session-start-failure-row-key'
import { RESTART_CONTINUATION_ROW_PREFIX } from '../../../agent-session/lifecycle/stopping/agent-session-stop-row-identity'
import {
  AGENT_SESSION_RESTART_CONTINUATION_ASKED_NOTE as ASKED,
  AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE as REFUSED,
  AGENT_SESSION_RESTART_CONTINUATION_UNCONFIRMED_NOTE as UNCONFIRMED,
  AGENT_SESSION_RESTART_NOT_CONNECTED_NOTE as DISCONNECTED,
  isRestartContinuationInstruction,
  isRestartOwnershipRefusal
} from '../../../agent-session/lifecycle/stopping/agent-session-restart-continuation'
import {
  agentJournalItemSubagentId,
  isRootAgentJournalItem
} from '../../../agent-session/journal/agent-session-journal-producer'
import type { NativeChatMessage, NativeChatDisplayTextBlock } from '../../native-chat-types'
import { isNativeChatContextClear } from '../../../agent-session/conversation-context/agent-session-context-clear'

export function isNativeChatProviderRetryRow(message: NativeChatMessage): boolean {
  const block = message.blocks.length === 1 ? message.blocks[0] : undefined
  return (
    message.role === 'system' &&
    block?.type === 'text' &&
    block.failure?.kind === 'providerRetrying'
  )
}

function isHiddenLiveProviderRetryRow(message: NativeChatMessage): boolean {
  const block = message.blocks[0]
  return (
    block?.type === 'text' &&
    block.liveRetryShown === true &&
    agentJournalItemSubagentId(message) === null
  )
}

const START_FAILURE_ROW_PREFIX = structuredAgentSessionStartFailureRowIdentity('').clientMessageId

function isRestartStatusCandidate(id: string): boolean {
  if (id[0] !== 'o') {
    return false
  }
  const first = id['orca:'.length]
  return (
    (first === RESTART_CONTINUATION_ROW_PREFIX[0] ||
      first === START_FAILURE_ROW_PREFIX[0] ||
      first === '%') &&
    id.startsWith('orca:')
  )
}

export function restartDisplayMessage(
  item: AgentJournalRenderItem,
  row: NativeChatMessage | null
): NativeChatMessage | null {
  if (!row || (row.role !== 'user' && row.role !== 'system')) {
    return row
  }
  const { body } = item
  if (
    row.role === 'user' &&
    body.kind === 'message' &&
    body.role === 'user' &&
    body.blocks.length === 1
  ) {
    const block = body.blocks[0]
    if (
      block?.type === 'text' &&
      isRestartContinuationInstruction(block.text) &&
      isRootAgentJournalItem(item)
    ) {
      return {
        id: agentJournalSubmissionKey(`restart-continuation-row:${item.itemId}`),
        timestamp: row.timestamp,
        source: row.source,
        journalPosition: row.journalPosition,
        role: 'system',
        restartArtifact: 'instruction',
        blocks: [{ type: 'text', text: ASKED, tone: 'notice' }]
      }
    }
  }
  if (
    row.role === 'system' &&
    body.kind === 'status' &&
    isRestartStatusCandidate(item.itemId) &&
    isRootAgentJournalItem(item)
  ) {
    const key = parseAgentJournalItemKey(item.itemId)
    if (key?.provider !== 'orca') {
      return row
    }
    if (key.clientMessageId.startsWith(RESTART_CONTINUATION_ROW_PREFIX)) {
      return { ...row, restartArtifact: 'note' }
    }
    if (key.clientMessageId.startsWith(START_FAILURE_ROW_PREFIX)) {
      return { ...row, restartArtifact: 'startFailure' }
    }
  }
  return row
}

export function endsRestartRun(row: NativeChatMessage): boolean {
  return (row.role === 'user' && isRootAgentJournalItem(row)) || isNativeChatContextClear(row)
}

/** A reply can arrive without the best-effort success note. Tool calls also project as assistants. */
export function isRestartReply(row: NativeChatMessage): boolean {
  return (
    row.role === 'assistant' &&
    isRootAgentJournalItem(row) &&
    row.blocks.some((block) => block.type === 'text')
  )
}

export function partitionTranscriptItems(
  items: readonly AgentJournalRenderItem[],
  rejected: ReadonlySet<string>,
  inPlace: ReadonlySet<string>,
  replacedFailures: ReadonlySet<string>,
  messageFor?: (item: AgentJournalRenderItem) => NativeChatMessage | null
) {
  const visibleItems: AgentJournalRenderItem[] = []
  const unsentItems: AgentJournalRenderItem[] = []
  // Unsent messages join after collapse, but still separate restart attempts.
  let pendingBoundary = false
  let restartBoundaries: Set<string> | undefined
  for (const item of items) {
    const rejectedSend = rejected.has(item.itemId)
    const rejectedRow = rejectedSend ? messageFor?.(item) : undefined
    if (rejectedRow && endsRestartRun(rejectedRow)) {
      pendingBoundary = true
    }
    if (rejectedSend && rejectedRow?.restartArtifact !== 'instruction') {
      if (inPlace.has(item.itemId)) {
        unsentItems.push(item)
      }
      continue
    }
    if (replacedFailures.has(item.itemId)) {
      continue
    }
    if (
      pendingBoundary &&
      ((item.body.kind === 'message' &&
        item.body.role === 'user' &&
        item.body.blocks[0]?.type === 'text' &&
        item.body.blocks[0].text[0] === 'O') ||
        (item.body.kind === 'status' && isRestartStatusCandidate(item.itemId))) &&
      isRootAgentJournalItem(item)
    ) {
      const row = rejectedRow ?? messageFor?.(item)
      if (row?.restartArtifact) {
        restartBoundaries ??= new Set()
        restartBoundaries.add(row.id)
        pendingBoundary = false
      }
    }
    visibleItems.push(item)
  }
  return { visibleItems, unsentItems, pendingBoundary, restartBoundaries }
}

function restartOutcome(
  row: NativeChatMessage,
  previous?: NativeChatDisplayTextBlock
): NativeChatDisplayTextBlock {
  const block = row.blocks[0]
  if (block?.type === 'text') {
    if (row.restartArtifact === 'startFailure') {
      return {
        type: 'text',
        text: REFUSED,
        tone: 'error',
        failure: block.failure,
        restartFailureId: row.id
      }
    }
    if (block.tone === 'error') {
      if (block.text === DISCONNECTED) {
        return previous?.restartFailureId &&
          isRestartOwnershipRefusal(previous.failure?.refusal?.code)
          ? { ...previous, text: DISCONNECTED }
          : { type: 'text', text: DISCONNECTED, tone: 'error' }
      }
      return previous?.restartFailureId ? previous : { type: 'text', text: REFUSED, tone: 'error' }
    }
    if (block.tone === 'warning') {
      return { type: 'text', text: UNCONFIRMED, tone: 'warning' }
    }
  }
  return { type: 'text', text: ASKED, tone: 'notice' }
}

/** Consumes the builder's fresh delivered array. Only slots change, never the cached rows. */
export function collapseProviderRetryRuns(
  delivered: NativeChatMessage[],
  restartBoundaries?: ReadonlySet<string>
): { rows: NativeChatMessage[]; canClaimStartFailure: boolean } {
  let openRuns: Map<string | null, number> | undefined
  let superseded = false
  let restart:
    | { at: number; first: NativeChatMessage; block: NativeChatDisplayTextBlock }
    | undefined
  let canClaimStartFailure = false
  let write = 0
  const slots: (NativeChatMessage | null)[] = delivered
  for (let read = 0; read < delivered.length; read++) {
    const row = delivered[read]!
    const artifact = row.restartArtifact
    if (isNativeChatProviderRetryRow(row)) {
      if (isHiddenLiveProviderRetryRow(row)) {
        continue
      }
      const agent = agentJournalItemSubagentId(row)
      openRuns ??= new Map()
      const previous = openRuns.get(agent)
      if (previous !== undefined) {
        slots[previous] = null
        superseded = true
      }
      openRuns.set(agent, write)
    } else {
      if (openRuns?.size) {
        if (isNativeChatContextClear(row)) {
          openRuns.clear()
        } else {
          openRuns.delete(agentJournalItemSubagentId(row))
        }
      }
      if (restart && (endsRestartRun(row) || (artifact && restartBoundaries?.has(row.id)))) {
        restart = undefined
        canClaimStartFailure = false
      }
      if (canClaimStartFailure && isRestartReply(row)) {
        canClaimStartFailure = false
      }
      if (artifact && (artifact !== 'startFailure' || canClaimStartFailure)) {
        // Only an instruction opens an attempt. Its first failure or outcome settles it.
        canClaimStartFailure = artifact === 'instruction'
        const block = restartOutcome(row, restart?.block)
        restart ??= { at: write++, first: row, block }
        restart.block = block
        delivered[restart.at] = { ...restart.first, blocks: [block] }
        continue
      }
    }
    if (write !== read) {
      delivered[write] = row
    }
    write++
  }
  if (write !== delivered.length) {
    delivered.length = write
  }
  return {
    rows: superseded ? slots.filter((row) => row !== null) : delivered,
    canClaimStartFailure
  }
}
