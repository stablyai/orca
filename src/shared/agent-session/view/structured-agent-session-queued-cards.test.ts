import { expect, it } from 'vitest'
import type { AgentSessionQueuedMessage } from '../requests/agent-session-queued-message-wire'
import {
  projectQueuedMessageCards,
  queuedAgentSwitch,
  queuedMessageCardSteers
} from './structured-agent-session-queued-cards'
import { queuedMessageCardSendNowAction } from './queued-message-send-now-action'

function message(
  messageId: string,
  position: number,
  targetAgent?: AgentSessionQueuedMessage['targetAgent']
): AgentSessionQueuedMessage {
  return {
    messageId,
    position,
    state: 'waiting',
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: messageId }]
    },
    ...(targetAgent ? { targetAgent } : {})
  }
}

it('projects switchesTo across queued cards, disables steering on switch cards, and finds the first queued switch', () => {
  const cards = projectQueuedMessageCards(
    [message('m1', 0), message('m2', 1, 'codex'), message('m3', 2, 'claude')],
    [],
    { chatAgent: 'claude', agentWorking: true }
  )

  expect(cards.map((card) => card.switchesTo)).toEqual([undefined, 'codex', 'claude'])
  expect(cards.map((card) => queuedMessageCardSteers(card))).toEqual([true, false, false])
  expect(cards.map((card) => card.waitsForAgent)).toEqual([undefined, true, true])
  expect(queuedAgentSwitch(cards)).toEqual({ agent: 'codex', messageId: 'm2' })
})

it('omits busy send-now action on cross-agent cards while keeping idle Send working', () => {
  const switchingCard = { hold: 'turn' as const, switchesTo: 'codex' }
  expect(queuedMessageCardSendNowAction(switchingCard, true, false)).toBeNull()
  expect(queuedMessageCardSendNowAction(switchingCard, true, true)).toBeNull()
  expect(queuedMessageCardSendNowAction(switchingCard, false, false)).toBe('send')
})
