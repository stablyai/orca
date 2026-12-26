import { expect, it } from 'vitest'
import type { AgentSessionQueuedMessage } from '../requests/agent-session-queued-message-wire'
import { structuredAgentSessionQueueSendsNext } from './structured-agent-session-queue-sends-next'
import {
  projectQueuedMessageCards,
  queuedMessageCardOffersSend
} from './structured-agent-session-queued-cards'

const message = (messageId: string, position: number, targetAgent?: string) =>
  ({
    messageId,
    position,
    state: 'waiting',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: messageId }] },
    ...(targetAgent ? { targetAgent } : {})
  }) satisfies AgentSessionQueuedMessage

const switching = [message('next', 0, 'claude'), message('later', 1, 'claude')]

it('reads the queue as about to send, except for an agent switch that background tasks hold', () => {
  const held = { agent: 'codex', isWorking: false, isMonitoring: true }
  const sendsNext = (queuedMessages: AgentSessionQueuedMessage[], chat = held) =>
    structuredAgentSessionQueueSendsNext({ nextQueuedMessageId: 'next', queuedMessages }, chat)
  expect(sendsNext(switching)).toBe(false)
  expect(sendsNext(switching, { ...held, isMonitoring: false })).toBe(true)
  expect(sendsNext([message('next', 0), message('later', 1, 'antigravity')])).toBe(true)
})

it('withholds Send for a switch held by background work while allowing a turn interrupt', () => {
  const held = { chatAgent: 'codex', nextWhileMonitoring: 'next' }
  const image = { type: 'image-ref', path: 'sample.png' } as const
  const first = switching[0]
  const queue = [
    { ...first, body: { ...first.body, blocks: [...first.body.blocks, image] } },
    switching[1]
  ]
  const cards = projectQueuedMessageCards(queue, [], held)
  expect(cards.map((card) => card.messageId)).toEqual(['next', 'later'])
  expect(cards[0]).toMatchObject({ text: 'next', images: [image], switchesTo: 'claude' })
  expect(cards.map((card) => card.waitsForBackgroundTasks)).toEqual([true, undefined])
  expect(cards.map((card) => card.waitsForAgent)).toEqual([true, true])

  const offers = (session: Parameters<typeof projectQueuedMessageCards>[2]) =>
    projectQueuedMessageCards(switching, [], session).map((card) =>
      queuedMessageCardOffersSend(card, Boolean(session.agentWorking))
    )
  expect(offers(held)).toEqual([false, false])
  expect(offers({ ...held, chatAgent: 'gemini' })).toEqual([false, false])
  expect(offers({ ...held, chatAgent: 'claude' })).toEqual([true, true])
  expect(offers({ chatAgent: 'codex', agentWorking: true })).toEqual([true, false])
  expect(offers({ chatAgent: 'codex' })).toEqual([true, true])
})
