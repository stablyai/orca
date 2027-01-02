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

function nativeChatForkTurnContext(
  items: readonly AgentJournalRenderItem[],
  journal: Omit<NativeChatTurnJournal, 'items'> = { submissions: [] }
) {
  const messages = projectStructuredAgentSessionMessages(items, [], journal.submissions).filter(
    isRootAgentJournalItem
  )
  const { turnKeys } = nativeChatTurnMembership(messages, { ...journal, items })
  return { messages, turnKeys }
}

/** Forkable responses belonging to the conversation's newest turn. */
export function nativeChatLatestTurnForkableItemIds(
  items: readonly AgentJournalRenderItem[],
  forkableItemIds: ReadonlySet<string>,
  journal: Omit<NativeChatTurnJournal, 'items'> = { submissions: [] }
): ReadonlySet<string> {
  const { messages, turnKeys } = nativeChatForkTurnContext(items, journal)
  const latestTurn = turnKeys.findLast((key) => key !== undefined)
  const ids = new Set<string>()
  if (latestTurn === undefined) {
    return ids
  }
  messages.forEach((message, index) => {
    if (
      turnKeys[index] === latestTurn &&
      forkableItemIds.has(message.id) &&
      message.role === 'assistant' &&
      message.source === 'transcript' &&
      !message.agentStart
    ) {
      ids.add(message.id)
    }
  })
  return ids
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
  const { messages, turnKeys } = nativeChatForkTurnContext(items, journal)
  const selectedTurn = turnKeys[messages.findIndex((message) => message.id === throughItemId)]
  return (
    selectedTurn === undefined || selectedTurn !== turnKeys.findLast((key) => key !== undefined)
  )
}
