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

export function queueBatchClientBlock({
  stopping,
  prompt,
  editing,
  working,
  current
}: {
  stopping?: boolean
  prompt?: boolean
  editing: boolean
  working?: boolean
  current: boolean
}): AgentSessionQueueBatchBlock | undefined {
  if (stopping) {
    return 'stopping'
  }
  if (prompt) {
    return 'prompt'
  }
  if (editing) {
    return 'editing'
  }
  if (working) {
    return 'working'
  }
  return current ? undefined : 'unavailable'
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
