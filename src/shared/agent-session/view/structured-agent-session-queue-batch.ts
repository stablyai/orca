import { structuralValuesEqual } from '../../collections/structural-value-equality'
import type { AgentJournalCursor } from '../journal/agent-session-journal-identity'
import type { AgentJournalMessageItem } from '../journal/agent-session-journal-types'
import {
  readAgentSessionExecutionOptions,
  type AgentSessionExecutionOptions
} from '../options/protocol/agent-session-execution-options'
import { queuedCardTurnOptions } from '../lifecycle/provider-switch/agent-session-provider-switch'
import type { StructuredAgentSessionTargetSelection } from '../requests/structured-agent-session-send-mutation'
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
    if (
      revision &&
      source?.[0]?.batchRevision === revision &&
      source.length === cards?.length &&
      // Per-card retry restrictions can change without a batch revision.
      (source === cards ||
        cards.every(
          (card, index) =>
            card.retryRevision === source?.[index]?.retryRevision &&
            card.writerRetryBlocked === source?.[index]?.writerRetryBlocked
        ))
    ) {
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
  optionsAgent?: string
  unattended?: boolean
  recovers?: string
  targetSelection?: StructuredAgentSessionTargetSelection
  /** The card's admission proof cannot be transferred to a new message ID. */
  preserveOnSplit?: boolean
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

export type QueueBatchRun<TCard extends QueueBatchRow = QueueBatchRow> = {
  cards: TCard[]
  options: ReturnType<typeof readAgentSessionExecutionOptions>
  targetSelection?: StructuredAgentSessionTargetSelection
}

function batchCardOptions(
  card: QueueBatchRow,
  picksApply: boolean,
  currentAgent: string | undefined,
  cardAgent: string | undefined,
  switchedAtFence: number | undefined
) {
  if (picksApply && cardAgent !== currentAgent) {
    // Once a run moves away from the chat's current agent, pre-switch card.options are stale.
    return card.targetSelection
      ? readAgentSessionExecutionOptions(card.targetSelection.options)
      : null
  }
  return readAgentSessionExecutionOptions(
    queuedCardTurnOptions(card, picksApply, {
      ...(cardAgent ? { provider: cardAgent } : {}),
      ...(switchedAtFence !== undefined ? { providerSwitchedAtFence: switchedAtFence } : {})
    })
  )
}

export function queueBatchCompatibility<TCard extends QueueBatchRow>(
  cards: readonly TCard[],
  currentAgent: string | undefined,
  /** True while switching is released: cards split into contiguous same-agent runs. */
  picksApply = false,
  switchedAtFence?: number
):
  | {
      options: ReturnType<typeof readAgentSessionExecutionOptions>
      runs: QueueBatchRun<TCard>[]
      block?: never
    }
  | { block: AgentSessionQueueBatchBlock } {
  const runs: QueueBatchRun<TCard>[] = []
  let activeAgent = currentAgent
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
      Object.entries(card.body).some(
        ([field, value]) => Boolean(value) && !Object.hasOwn(ordinaryBatchFields, field)
      )
    ) {
      return { block: 'separate' }
    }
    const target = picksApply ? card.targetSelection : undefined
    const cardAgent = target?.agent ?? activeAgent
    const cardOptions = batchCardOptions(card, picksApply, currentAgent, cardAgent, switchedAtFence)
    const last = runs.at(-1)
    const sameRunAgent = last !== undefined && (!picksApply || cardAgent === activeAgent)
    if (!sameRunAgent) {
      activeAgent = cardAgent
      runs.push({
        cards: [card],
        options: cardOptions,
        ...(target ? { targetSelection: target } : {})
      })
      continue
    }
    const inheritsSwitchedRun = picksApply && !target && cardAgent !== currentAgent
    if (
      (!inheritsSwitchedRun && !structuralValuesEqual(last.options, cardOptions)) ||
      (picksApply &&
        target?.permissionMode !== undefined &&
        last.targetSelection?.permissionMode !== target.permissionMode)
    ) {
      return { block: 'settings' }
    }
    last.cards.push(card)
  }
  // Only later multi-card runs are replaced by a single new queue row.
  if (
    runs.some(
      ({ cards }, index) =>
        index > 0 && cards.length > 1 && cards.some((card) => card.preserveOnSplit)
    )
  ) {
    return { block: 'separate' }
  }
  return { options: runs[0]?.options ?? null, runs }
}
