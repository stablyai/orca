import { expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../journal/agent-session-journal-types'
import type { AgentSessionQueuedMessage } from '../requests/agent-session-queued-message-wire'
import { projectQueuedMessageCards } from './structured-agent-session-queued-cards'
import {
  queueBatchClientBlock,
  queueBatchCompatibility,
  queueBatchLive,
  queueBatchOffer
} from './structured-agent-session-queue-batch'

function queue(
  extra: Partial<AgentSessionQueuedMessage>[] = [{}, {}]
): AgentSessionQueuedMessage[] {
  return extra.map((fields, position) => ({
    messageId: `m${position}`,
    position,
    state: 'waiting',
    batchRevision: 'rev-1',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: `note ${position}` }] },
    ...fields
  }))
}

function offer(
  chatAgent: string,
  options: {
    live: boolean
    turnId?: string | null
    queueSendsNext?: boolean
    messages?: AgentSessionQueuedMessage[]
  }
) {
  const messages = options.messages ?? queue()
  const cards = projectQueuedMessageCards(messages, [], { chatAgent, agentWorking: true })
  const live = queueBatchLive(
    options.live,
    options.turnId === undefined ? 'turn-7' : options.turnId,
    options.queueSendsNext ?? false
  )
  // The agent is working: only a live target lifts the wait.
  return shape(queueBatchOffer(messages, cards, queueBatchClientBlock({ working: !live }), live))
}

/** The offer as the person sees it and the payload a press would send. */
function shape(offer: ReturnType<typeof queueBatchOffer>) {
  return offer.block ? { block: offer.block } : { batch: offer.buildBatch() }
}

it('sends idle, joins a running turn on live hosts, and keeps older hosts waiting', () => {
  const idleMessages = queue()
  const idleCards = projectQueuedMessageCards(idleMessages, [], { chatAgent: 'claude' })
  const idleOffer = queueBatchOffer(idleMessages, idleCards, undefined)
  expect(shape(idleOffer)).toEqual({
    batch: { revision: 'rev-1', messageIds: ['m0', 'm1'] }
  })
  expect(idleOffer.batch).toBe(idleOffer.buildBatch?.())

  expect(offer('claude', { live: true })).toEqual({
    batch: { liveTurnId: 'turn-7', revision: 'rev-1', messageIds: ['m0', 'm1'] }
  })

  // An older host, a command turn, or the queue about to drain on its own never sends a live target.
  for (const stale of [
    offer('claude', { live: false }),
    offer('claude', { live: true, turnId: 'compact:turn-7' }),
    offer('claude', { live: true, turnId: null }),
    offer('claude', { live: true, queueSendsNext: true })
  ]) {
    expect(stale).toEqual({ block: 'working' })
  }
})

it('blocks a live batch holding another agent pick, while stronger blockers still win', () => {
  const picked = queue([{}, { targetAgent: 'codex' }])
  expect(offer('claude', { live: true, messages: picked })).toEqual({ block: 'settings' })
  expect(offer('claude', { live: true, messages: queue([{}, { paused: true }]) })).toEqual({
    block: 'held'
  })
  const cards = projectQueuedMessageCards(picked, [], { chatAgent: 'claude', agentWorking: true })
  const live = queueBatchLive(true, 'turn-7', false)
  expect(queueBatchOffer(picked, cards, queueBatchClientBlock({ stopping: true }), live)).toEqual({
    block: 'stopping'
  })
})

it('holds a batch when a saved card contains execution options this reader cannot interpret', () => {
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'queued' }]
  }
  const card = {
    body,
    holdReason: null,
    queuedAt: null,
    optionsInvalid: true as const
  }
  expect(queueBatchCompatibility([card], 'opencode')).toEqual({ block: 'settings' })
  expect(queueBatchCompatibility([card], 'opencode', true, 2)).toEqual({ block: 'settings' })
  expect(
    queueBatchCompatibility([{ ...card, optionsAgent: 'opencode' }], 'opencode', true, 2)
  ).toEqual({ block: 'settings' })
  expect(
    queueBatchCompatibility([{ ...card, optionsAgent: 'claude' }], 'opencode', true, 2)
  ).toMatchObject({ options: null })
  const replacement = {
    ...card,
    targetSelection: {
      agent: 'opencode' as const,
      options: { interactionMode: 'opencode:reviewer' }
    }
  }
  expect(queueBatchCompatibility([replacement], 'opencode', true)).toMatchObject({
    options: { interactionMode: 'opencode:reviewer' }
  })
  expect(queueBatchCompatibility([replacement], 'opencode', false)).toEqual({ block: 'settings' })
})
