import { expect, it } from 'vitest'
import type { AgentSessionQueuedMessage } from '../requests/agent-session-queued-message-wire'
import { structuredAgentSessionQueueSendsNext } from './structured-agent-session-queue-sends-next'
import { projectQueuedMessageCards } from './structured-agent-session-queued-cards'

const message = (messageId: string, position: number, targetAgent?: string) =>
  ({
    messageId,
    position,
    state: 'waiting',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: messageId }] },
    ...(targetAgent ? { targetAgent } : {})
  }) satisfies AgentSessionQueuedMessage

const switching = [message('next', 0, 'antigravity'), message('later', 1, 'antigravity')]

it('reads the queue as about to send, except for an agent switch that background tasks hold', () => {
  const held = { agent: 'codex', isWorking: false, isMonitoring: true }
  const sendsNext = (queuedMessages: AgentSessionQueuedMessage[], chat = held) =>
    structuredAgentSessionQueueSendsNext({ nextQueuedMessageId: 'next', queuedMessages }, chat)
  expect(sendsNext(switching)).toBe(false)
  expect(sendsNext(switching, { ...held, isMonitoring: false })).toBe(true)
  expect(sendsNext([message('next', 0), message('later', 1, 'antigravity')])).toBe(true)
})

it('keeps a held switch labelled and offers no new Send on picks the host refuses', () => {
  const cards = (chatAgent: string) =>
    projectQueuedMessageCards(switching, [], { chatAgent, nextWhileMonitoring: 'next' })
  expect(cards('codex').map((card) => card.waitsForBackgroundTasks)).toEqual([true, undefined])
  expect(cards('codex').map((card) => card.waitsForAgent)).toEqual([undefined, true])
  expect(cards('gemini').map((card) => card.waitsForAgent)).toEqual([true, true])
})
