// "Fork from this response", decided the same way on desktop and phone.

import type { AgentSessionCapabilities } from '../../../agent-session/capabilities/agent-session-capabilities'
import type { StructuredAgentSessionHostCapabilityState } from '../../../agent-session/capabilities/structured-agent-session-host-capability'
import { isRootAgentJournalItem } from '../../../agent-session/journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../../agent-session/journal/agent-session-journal-types'
import { projectStructuredAgentSessionMessages } from '../../../agent-session/view/structured-agent-session-message-projection'
import type { NativeChatTurnJournal } from './native-chat-turn-membership'
import type { AgentSessionOptionsResult } from '../../../agent-session/options/protocol/agent-session-options-result'
import { AGENT_SESSION_FORKED_FROM_PRESENTATION } from '../../../agent-session/lifecycle/records/agent-session-fork'
import { nativeChatTurnMembership } from './native-chat-turn-membership'
import { nativeChatRowsInDrawOrder, nativeChatTurnDrawOrder } from './native-chat-turn-grouping'
import type { NativeChatMessage } from '../../native-chat-types'

/** What a chat can fork: nothing, not yet known (drawn disabled), or through which turns. */
export type NativeChatForkSupport =
  | { kind: 'none' }
  | { kind: 'unknown' }
  | {
      kind: 'known'
      fork: NonNullable<AgentSessionCapabilities['fork']>
      inheritedOriginal?: boolean
    }

/** `agent` is the host's registered row for the chat's agent: undefined until the host has listed it.
 *  `session` is the chat's options answer about its installed agent; absent until that read lands. */
export function nativeChatForkSupport(
  host: StructuredAgentSessionHostCapabilityState,
  agent: { capabilities: Pick<AgentSessionCapabilities, 'fork' | 'portableFork'> } | undefined,
  session: AgentSessionOptionsResult['forkSupport'],
  inheritedOriginal: StructuredAgentSessionHostCapabilityState = 'unknown'
): NativeChatForkSupport {
  // Orca copies the replies an agent's own latest-only fork can't reach, so every reply offers Fork.
  const declared = agent?.capabilities
  const fork = declared?.fork === 'tip' && declared.portableFork ? 'portable' : declared?.fork
  if (
    host === 'unsupported' ||
    (agent && fork !== 'checkpoint' && fork !== 'tip' && fork !== 'portable') ||
    session === 'unsupported'
  ) {
    return { kind: 'none' }
  }
  return host === 'supported' && fork && session === 'supported'
    ? { kind: 'known', fork, inheritedOriginal: inheritedOriginal === 'supported' }
    : { kind: 'unknown' }
}

/** The journal rows a fork can go through: the chat's own agent's messages. A displayed row that only
 *  reads as a response (a tool call, or a status projected as a plan) maps to none of them. */
export function nativeChatForkInventory(
  items: readonly Pick<AgentJournalRenderItem, 'itemId' | 'body' | 'agentId' | 'sequence'>[]
): { forkableItemIds: ReadonlySet<string>; inheritedThroughSequence: number } {
  const forkableItemIds = new Set<string>()
  let inheritedThroughSequence = 0
  for (const item of items) {
    if (
      item.body.kind === 'status' &&
      item.body.presentation === AGENT_SESSION_FORKED_FROM_PRESENTATION
    ) {
      inheritedThroughSequence = item.sequence
    }
    if (
      item.body.kind === 'message' &&
      item.body.role === 'assistant' &&
      isRootAgentJournalItem(item)
    ) {
      forkableItemIds.add(item.itemId)
    }
  }
  return { forkableItemIds, inheritedThroughSequence }
}

/** The response `/fork` copies through: the chat's newest forkable one still in its current context. */
export function nativeChatLatestForkItemId(
  items: readonly Pick<AgentJournalRenderItem, 'itemId' | 'sequence'>[],
  chat: { contextFloorSequence: number; forkableItemIds: ReadonlySet<string> }
): string | undefined {
  let latest: Pick<AgentJournalRenderItem, 'itemId' | 'sequence'> | undefined
  for (const item of items) {
    if (
      chat.forkableItemIds.has(item.itemId) &&
      item.sequence > chat.contextFloorSequence &&
      (!latest || item.sequence >= latest.sequence)
    ) {
      latest = item
    }
  }
  return latest?.itemId
}

/** A finished response of the chat's own agent, still in its current context. A fork copies through
 *  the end of that response's turn, so any of its responses can fork it: the phone offers each one,
 *  the desktop the turn's last words, where its response actions sit. */
export function nativeChatRowOffersFork(
  row: {
    message: NativeChatMessage
    /** Inside a subagent's section, whose replies are no root turn. */
    inSubagentSection: boolean
    turnWorking: boolean
    /** The row belongs to the conversation's newest turn. */
    inLatestTurn: boolean
  },
  chat: {
    support: NativeChatForkSupport
    contextFloorSequence: number
    forkableItemIds: ReadonlySet<string>
    inheritedThroughSequence?: number
  }
): boolean {
  const { message } = row
  const sequence = message.journalPosition?.sequence
  return (
    chat.support.kind !== 'none' &&
    message.role === 'assistant' &&
    chat.forkableItemIds.has(message.id) &&
    message.source === 'transcript' &&
    !message.agentStart &&
    !row.inSubagentSection &&
    isRootAgentJournalItem(message) &&
    !row.turnWorking &&
    // Rows above a /clear are no longer in the agent's context.
    sequence !== undefined &&
    sequence > chat.contextFloorSequence &&
    (chat.support.kind === 'unknown' ||
      chat.support.fork !== 'tip' ||
      row.inLatestTurn ||
      (chat.support.inheritedOriginal === true && sequence <= (chat.inheritedThroughSequence ?? 0)))
  )
}

/** Nonlatest copied replies of tip-only agents need the host's original-resolution extension. */
export function nativeChatForkRequiresInheritedOriginal(
  items: readonly AgentJournalRenderItem[],
  fork: NonNullable<AgentSessionCapabilities['fork']>,
  throughItemId: string,
  journal: Omit<NativeChatTurnJournal, 'items'> = { submissions: [] }
): boolean {
  if (fork !== 'tip') {
    return false
  }
  const selected = items.find((item) => item.itemId === throughItemId)
  if (!selected || selected.sequence > nativeChatForkInventory(items).inheritedThroughSequence) {
    return false
  }
  const messages = projectStructuredAgentSessionMessages(items, [], journal.submissions).filter(
    isRootAgentJournalItem
  )
  const { turnKeys } = nativeChatTurnMembership(messages, { ...journal, items })
  const selectedTurn = turnKeys[messages.findIndex((message) => message.id === throughItemId)]
  return (
    selectedTurn === undefined || selectedTurn !== turnKeys.findLast((key) => key !== undefined)
  )
}

/** Where a user turn opener forks from: the finished response right before it, or a fresh chat when it opens the current context. */
export type NativeChatUserForkTarget =
  | { kind: 'checkpoint'; throughMessage: NativeChatMessage }
  | { kind: 'fresh' }

/** Resolve the fork checkpoint immediately before a user turn opener without skipping unanswered turns or unloaded history. */
export function nativeChatUserRowForkTarget(
  row: {
    message: NativeChatMessage
    messages: readonly NativeChatMessage[]
    turnKey: string | undefined
    turnKeyOf: (messageId: string) => string | undefined
    liveTurnKey: string | undefined
    latestTurnKey: string | undefined
    drawOrder?: readonly number[] | null
    agentWorking: boolean
    hasOlder: boolean
  },
  chat: Parameters<typeof nativeChatRowOffersFork>[1]
): NativeChatUserForkTarget | null {
  const { message, messages } = row
  const seq = message.journalPosition?.sequence
  if (
    chat.support.kind === 'none' ||
    message.role !== 'user' ||
    message.source !== 'transcript' ||
    row.turnKey !== message.id ||
    message.queued ||
    message.unsent ||
    message.command !== undefined ||
    message.sentAs !== undefined ||
    message.from !== undefined ||
    message.asker !== undefined ||
    message.automationRun !== undefined ||
    !isRootAgentJournalItem(message) ||
    seq === undefined ||
    seq <= chat.contextFloorSequence
  ) {
    return null
  }
  const turnKeys = messages.map((m) => row.turnKeyOf(m.id))
  const openers = new Set(
    messages.filter((m, i) => m.role === 'user' && turnKeys[i] === m.id).map((m) => m.id)
  )
  const ordered = nativeChatRowsInDrawOrder(
    messages,
    row.drawOrder ?? nativeChatTurnDrawOrder(messages, turnKeys, openers)
  )
  const index = ordered.findIndex((c) => c.id === message.id)
  if (index === -1) {
    return null
  }
  let sawPriorAssistant = false
  for (let j = index - 1; j >= 0; j -= 1) {
    const candidate = ordered[j]
    const cSeq = candidate?.journalPosition?.sequence
    if (cSeq !== undefined && cSeq <= chat.contextFloorSequence) {
      break
    }
    const cTurnKey = candidate ? row.turnKeyOf(candidate.id) : undefined
    if (!candidate || !isRootAgentJournalItem(candidate) || cTurnKey === message.id) {
      continue
    }
    if (
      candidate.role === 'assistant' &&
      candidate.source === 'transcript' &&
      !candidate.agentStart
    ) {
      sawPriorAssistant = true
      if (!chat.forkableItemIds.has(candidate.id)) {
        continue
      }
      const turnWorking =
        row.agentWorking && (cTurnKey === undefined || cTurnKey === row.liveTurnKey)
      const inLatestTurn = cTurnKey !== undefined && cTurnKey === row.latestTurnKey
      const offered = nativeChatRowOffersFork(
        { message: candidate, inSubagentSection: false, turnWorking, inLatestTurn },
        chat
      )
      return offered ? { kind: 'checkpoint', throughMessage: candidate } : null
    }
    if (
      candidate.role === 'user' &&
      !candidate.unsent &&
      !candidate.queued &&
      candidate.command === undefined &&
      cTurnKey === candidate.id
    ) {
      return null
    }
  }
  const firstSeq = messages[0]?.journalPosition?.sequence
  return sawPriorAssistant ||
    (row.hasOlder && (firstSeq === undefined || chat.contextFloorSequence < firstSeq))
    ? null
    : { kind: 'fresh' }
}
