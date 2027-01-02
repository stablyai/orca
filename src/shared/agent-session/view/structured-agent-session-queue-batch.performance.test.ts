import { expect, it } from 'vitest'
import type { AgentSessionQueuedMessage } from '../requests/agent-session-queued-message-wire'
import {
  projectQueuedMessageCards,
  type QueuedMessageCard
} from './structured-agent-session-queued-cards'
import { createQueueBatchOffer, queueBatchLive } from './structured-agent-session-queue-batch'

function queue(count: number, revision: string): AgentSessionQueuedMessage[] {
  return Array.from({ length: count }, (_, position) => ({
    messageId: `m${position}`,
    position,
    state: 'waiting',
    batchRevision: revision,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: `note ${position}` }] }
  }))
}

// Guards #70758: a streamed reply re-renders the queue every token, so Send all's offer must not re-walk the cards.
it('walks the displayed cards once per changed input and never per unchanged streamed update', () => {
  const messages = queue(51, 'rev-1')
  let cardReads = 0
  const cards: readonly QueuedMessageCard[] = new Proxy(
    projectQueuedMessageCards(messages, [], { chatAgent: 'hermes', agentWorking: true }),
    {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) {
          cardReads += 1
        }
        return Reflect.get(target, key, receiver)
      }
    }
  )
  const offer = createQueueBatchOffer()
  // Each render derives a fresh live target object from the same scalar turn.
  const render = (turnId: string) =>
    offer(messages, cards, undefined, queueBatchLive(true, turnId, false))

  const first = render('turn-1')
  expect(first.block).toBeUndefined()
  expect(cardReads).toBe(51)

  cardReads = 0
  for (let update = 0; update < 100; update += 1) {
    expect(render('turn-1')).toBe(first)
  }
  expect(cardReads).toBe(0)

  const next = render('turn-2')
  expect(cardReads).toBe(51)
  expect(next.buildBatch?.().liveTurnId).toBe('turn-2')

  // A drained queue lets go of the cards it last offered, so the next offer walks them afresh.
  cardReads = 0
  expect(offer.clear()).toBeUndefined()
  const fresh = render('turn-2')
  expect(cardReads).toBe(51)
  expect(fresh === next).toBe(false)
})
