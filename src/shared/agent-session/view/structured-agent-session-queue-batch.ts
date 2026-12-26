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
import { isStructuredAgentSessionCommandTurnId } from './structured-agent-session-command-turn-identity'

export const QUEUE_BATCH_METHOD = 'agentSession.queuedMessagesSendAll'

export type QueueBatchControl = {
  block: AgentSessionQueueBatchBlock | undefined
  send: () => Promise<boolean>
}

/** The running ordinary turn a batch may join, on a host advertising `agent-session.queue-batch-live.v1`. */
export type QueueBatchLive = { turnId: string }

/** Only a real running turn is a target: never a command, nor the queue about to drain on its own. */
export function queueBatchLive(
  liveSupported: boolean,
  turnId: string | null | undefined,
  queueSendsNext: boolean
): QueueBatchLive | undefined {
  return liveSupported &&
    turnId &&
    !queueSendsNext &&
    !isStructuredAgentSessionCommandTurnId(turnId)
    ? { turnId }
    : undefined
}

const limitHeldLists = new WeakMap<AgentSessionQueuedMessage[], AgentSessionQueuedMessage[]>()

/** Marks what a limit holds, since the published pause leaves the limit out. The same list
 *  keeps the same marked list, so an unchanged queue publishes nothing. */
export function markLimitHeld(list: AgentSessionQueuedMessage[]): AgentSessionQueuedMessage[] {
  const marked =
    limitHeldLists.get(list) ??
    list.map((card) => (card.queuePaused ? { ...card, limitHeld: true as const } : card))
  limitHeldLists.set(list, marked)
  return marked
}

/** Clear all takes only the person's cards and automation runs, never another agent's or Orca's. */
export const queueClearIds = (cards: readonly QueuedMessageCard[]): string[] =>
  cards.flatMap((card) =>
    card.hold === 'sending' || card.from || card.orca ? [] : [card.messageId]
  )

/** A blocker update has the same card revision and does not invalidate card projections; a limit
 *  that starts or ends does, as it changes which messages show. */
export function createQueueBatchCardSource() {
  let latest: readonly AgentSessionQueuedMessage[] | null = null
  let source: readonly AgentSessionQueuedMessage[] | null = null
  return (cards: readonly AgentSessionQueuedMessage[] | null) => {
    const revision = cards?.[0]?.batchRevision
    if (
      revision &&
      source?.[0]?.batchRevision === revision &&
      source.length === cards?.length &&
      (cards === latest ||
        source.every((card, index) => card.limitHeld === cards[index]?.limitHeld))
    ) {
      latest = cards
      return source
    }
    latest = cards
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

type QueueBatchOffer =
  | {
      /** The request payload, built on first call: call it only from a press, never in render. */
      buildBatch: () => AgentSessionQueueBatch
      /** `buildBatch()`, for callers that read the payload only inside a press. */
      readonly batch: AgentSessionQueueBatch
      block?: never
    }
  | { buildBatch?: never; batch?: never; block: AgentSessionQueueBatchBlock }

export function queueBatchOffer(
  messages: readonly AgentSessionQueuedMessage[] | null,
  cards: readonly QueuedMessageCard[],
  clientBlock: AgentSessionQueueBatchBlock | undefined,
  live?: QueueBatchLive
): QueueBatchOffer {
  const head = messages?.[0]
  const block = clientBlock ?? head?.batchBlock
  if (block) {
    return { block: Object.hasOwn(QUEUE_BATCH_BLOCK_COPY, block) ? block : 'unavailable' }
  }
  if (!head?.batchRevision || cards.length < 2) {
    return { block: 'changed' }
  }
  let sending = false
  let held = false
  let command = false
  let separate = false
  let otherAgent = false
  for (const card of cards) {
    sending ||= card.hold === 'sending'
    held ||= card.hold === 'paused'
    command ||= card.command === true
    // Paired mobile (and an empty desktop chat) displays waiting mail as cards.
    separate ||= Boolean(card.from) || card.automationRun === true
    otherAgent ||= card.targetsOtherAgent === true
  }
  const reason = sending
    ? 'working'
    : held
      ? 'held'
      : command
        ? 'command'
        : separate
          ? 'separate'
          : live && otherAgent
            ? 'settings'
            : undefined
  if (reason) {
    return { block: reason }
  }
  const revision = head.batchRevision
  let batch: AgentSessionQueueBatch | undefined
  // Never built for a control a blocker or local action holds disabled.
  const buildBatch = () => {
    batch ??= {
      ...(live ? { liveTurnId: live.turnId } : {}),
      revision,
      messageIds: cards.map(({ messageId }) => messageId)
    }
    return batch
  }
  return {
    buildBatch,
    get batch() {
      return buildBatch()
    }
  }
}

/** Recomputes only when the cards, queue, blocker or live target change, never per streamed update. */
export function createQueueBatchOffer() {
  let last: { inputs: readonly unknown[]; offer: QueueBatchOffer } | null = null
  const offer = (
    messages: readonly AgentSessionQueuedMessage[] | null,
    cards: readonly QueuedMessageCard[],
    clientBlock: AgentSessionQueueBatchBlock | undefined,
    live?: QueueBatchLive
  ): QueueBatchOffer => {
    const inputs = [messages, cards, clientBlock, live?.turnId]
    const previous = last
    if (previous && inputs.every((input, index) => input === previous.inputs[index])) {
      return previous.offer
    }
    const next = queueBatchOffer(messages, cards, clientBlock, live)
    last = { inputs, offer: next }
    return next
  }
  /** Drops the retained cards once no batch is offered, as when the queue drains. */
  offer.clear = (): undefined => {
    last = null
    return undefined
  }
  return offer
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
  return { options: runs[0]?.options ?? null, runs }
}
