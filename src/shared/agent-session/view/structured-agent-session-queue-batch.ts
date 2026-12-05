import { structuralValuesEqual } from '../../collections/structural-value-equality'
import type { AgentJournalCursor } from '../journal/agent-session-journal-identity'
import type { AgentJournalMessageItem } from '../journal/agent-session-journal-types'
import {
  readAgentSessionExecutionOptions,
  type AgentSessionExecutionOptions
} from '../options/protocol/agent-session-execution-options'
import {
  queuedCardOptionsSupersededByProviderSwitch,
  type AgentSessionJournalPosition
} from '../lifecycle/provider-switch/agent-session-provider-switch'
import {
  QUEUE_BATCH_BLOCK_COPY,
  type AgentSessionQueuedMessage,
  type AgentSessionQueueBatch,
  type AgentSessionQueueBatchBlock
} from '../requests/agent-session-queued-message-wire'
import type { QueuedMessageCard } from './structured-agent-session-queued-cards'
import { structuredAgentSessionDomainFingerprint } from '../lifecycle/operations/structured-agent-session-mutation'

export const QUEUE_BATCH_METHOD = 'agentSession.queuedMessagesSendAll'

export type QueueBatchControl = {
  block: AgentSessionQueueBatchBlock | undefined
  send: () => Promise<boolean>
}

/** A blocker update has the same card revision and does not invalidate card projections. */
export function createQueueBatchCardSource() {
  let source: readonly AgentSessionQueuedMessage[] | null = null
  return (cards: readonly AgentSessionQueuedMessage[] | null) => {
    const revision = cards?.[0]?.batchRevision
    if (revision && source?.[0]?.batchRevision === revision && source.length === cards?.length) {
      return source
    }
    source = revision ? cards : null
    return cards
  }
}

const clientBlocks = ['stopping', 'prompt', 'editing', 'working', 'unavailable'] as const
type ClientBatchBlock = (typeof clientBlocks)[number]

export function queueBatchClientBlock(
  state: Partial<Record<ClientBatchBlock, boolean>>
): ClientBatchBlock | undefined {
  return clientBlocks.find((block) => state[block])
}

export function queueBatchOffer(
  messages: readonly AgentSessionQueuedMessage[] | null,
  cards: readonly QueuedMessageCard[],
  clientBlock: AgentSessionQueueBatchBlock | undefined
):
  | { batch: AgentSessionQueueBatch; block?: never }
  | { batch?: never; block: AgentSessionQueueBatchBlock } {
  const head = messages?.[0]
  const block = clientBlock ?? head?.batchBlock
  if (block) {
    return { block: Object.hasOwn(QUEUE_BATCH_BLOCK_COPY, block) ? block : 'unavailable' }
  }
  if (!head?.batchRevision || cards.length < 2) {
    return { block: 'changed' }
  }
  if (cards.some((card) => card.hold === 'sending')) {
    return { block: 'working' }
  }
  if (cards.some((card) => card.hold === 'paused')) {
    return { block: 'held' }
  }
  if (cards.some((card) => card.command)) {
    return { block: 'command' }
  }
  // Paired mobile (and an empty desktop chat) displays waiting mail as cards.
  if (cards.some((card) => card.from)) {
    return { block: 'separate' }
  }
  return {
    batch: { revision: head.batchRevision, messageIds: cards.map(({ messageId }) => messageId) }
  }
}

export type QueueBatchAttempt = { key: string; operationId: string }

export function queueBatchAttempt(
  batch: AgentSessionQueueBatch,
  previous: QueueBatchAttempt | null,
  newId: () => string
): QueueBatchAttempt {
  const key = structuredAgentSessionDomainFingerprint({
    domain: QUEUE_BATCH_METHOD,
    sessionId: '',
    fields: batch
  })
  return previous?.key === key ? previous : { key, operationId: newId() }
}

type QueueBatchRow = {
  body: AgentJournalMessageItem
  holdReason: string | null
  queuedAt: AgentJournalCursor | null
  options?: AgentSessionExecutionOptions
  unattended?: boolean
  recovers?: string
  targetSelection?: { agent: string }
}

const ordinaryBatchFields = {
  kind: true,
  role: true,
  blocks: true,
  skills: true,
  typedBy: true,
  command: true,
  state: true,
  completedAt: true
}

function batchOptions(card: QueueBatchRow, switchedAt: AgentSessionJournalPosition | undefined) {
  return queuedCardOptionsSupersededByProviderSwitch(card.queuedAt, switchedAt)
    ? null
    : readAgentSessionExecutionOptions(card.options)
}

export function queueBatchCompatibility(
  cards: readonly QueueBatchRow[],
  switchedAt: AgentSessionJournalPosition | undefined,
  /** Set only while switching is released: a card picked for another agent switches as it
   *  dispatches, so it never joins a batch. */
  currentAgent: string | undefined
):
  | { options: ReturnType<typeof batchOptions>; block?: never }
  | { block: AgentSessionQueueBatchBlock } {
  const options = cards[0] ? batchOptions(cards[0], switchedAt) : null
  for (const card of cards) {
    if (card.holdReason !== null) {
      return { block: 'held' }
    }
    const first = card.body.blocks.find((block) => block.type === 'text' && block.text.length > 0)
    if (card.body.command || (first?.type === 'text' && first.text.startsWith('/'))) {
      return { block: 'command' }
    }
    if (
      card.unattended ||
      card.recovers ||
      (currentAgent !== undefined &&
        card.targetSelection &&
        card.targetSelection.agent !== currentAgent) ||
      Object.entries(card.body).some(
        ([field, value]) => Boolean(value) && !Object.hasOwn(ordinaryBatchFields, field)
      )
    ) {
      return { block: 'separate' }
    }
    if (!structuralValuesEqual(options, batchOptions(card, switchedAt))) {
      return { block: 'settings' }
    }
  }
  return { options }
}
