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
  targetAgent?: AgentSessionQueuedMessage['targetAgent'],
  extra: Partial<AgentSessionQueuedMessage> = {}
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
    ...(targetAgent ? { targetAgent } : {}),
    ...extra
  }
}

it('projects switchesTo across queued cards, keeps same-agent cards steerable after an earlier switch, and finds the first queued switch', () => {
  const cards = projectQueuedMessageCards(
    [message('m1', 0), message('m2', 1, 'codex'), message('m3', 2, 'claude')],
    [],
    { chatAgent: 'claude', agentWorking: true }
  )

  expect(cards.map((card) => card.switchesTo)).toEqual([undefined, 'codex', 'claude'])
  expect(cards.map((card) => card.targetsOtherAgent)).toEqual([undefined, true, undefined])
  expect(cards.map((card) => queuedMessageCardSteers(card))).toEqual([true, false, true])
  expect(cards.map((card) => card.waitsForAgent)).toEqual([undefined, true, undefined])
  expect(queuedMessageCardSendNowAction(cards[1]!, true, false)).toBeNull()
  expect(queuedMessageCardSendNowAction(cards[2]!, true, false)).toBe('steer')
  expect(queuedMessageCardSendNowAction(cards[2]!, true, true)).toBe('interrupt')
  expect(queuedAgentSwitch(cards)).toEqual({ agent: 'codex', messageId: 'm2' })
})

it('blocks busy steer and send-now on consecutive cross-agent cards targeting the same other agent', () => {
  const cards = projectQueuedMessageCards(
    [message('m1', 0, 'codex'), message('m2', 1, 'codex')],
    [],
    { chatAgent: 'claude', agentWorking: true }
  )

  expect(cards.map((card) => card.switchesTo)).toEqual(['codex', undefined])
  expect(cards.map((card) => card.targetsOtherAgent)).toEqual([true, true])
  expect(cards.map((card) => card.waitsForAgent)).toEqual([true, true])
  expect(cards.map((card) => queuedMessageCardSteers(card))).toEqual([false, false])
  expect(queuedMessageCardSendNowAction(cards[1]!, true, false)).toBeNull()
  expect(queuedMessageCardSendNowAction(cards[1]!, true, true)).toBeNull()
  expect(queuedMessageCardSendNowAction(cards[1]!, false, false)).toBe('send')
})

it('does not let returned or paused cards advance the agent cursor or determine queuedAgentSwitch', () => {
  const sameTargetAfterReturned = projectQueuedMessageCards(
    [message('m1', 0, 'codex', { state: 'returned' }), message('m2', 1, 'codex')],
    [],
    { chatAgent: 'claude', agentWorking: true }
  )
  expect(sameTargetAfterReturned.map((card) => card.switchesTo)).toEqual(['codex', 'codex'])
  expect(queuedAgentSwitch(sameTargetAfterReturned)).toEqual({ agent: 'codex', messageId: 'm2' })

  const activeAgentAfterReturned = projectQueuedMessageCards(
    [message('m1', 0, 'codex', { state: 'returned' }), message('m2', 1, 'claude')],
    [],
    { chatAgent: 'claude', agentWorking: true }
  )
  expect(activeAgentAfterReturned.map((card) => card.switchesTo)).toEqual(['codex', undefined])
  expect(queuedMessageCardSteers(activeAgentAfterReturned[1]!)).toBe(true)
  expect(queuedAgentSwitch(activeAgentAfterReturned)).toBeNull()

  const eligibleAfterPaused = projectQueuedMessageCards(
    [message('m1', 0, 'codex', { paused: true }), message('m2', 1, 'antigravity')],
    [],
    { chatAgent: 'claude', agentWorking: true }
  )
  expect(queuedAgentSwitch(eligibleAfterPaused)).toEqual({ agent: 'antigravity', messageId: 'm2' })

  const onlyPausedSwitch = projectQueuedMessageCards(
    [message('m1', 0, 'codex', { paused: true })],
    [],
    { chatAgent: 'claude', agentWorking: true }
  )
  expect(queuedAgentSwitch(onlyPausedSwitch)).toBeNull()
})

it('omits busy send-now action on cross-agent cards while keeping idle Send and same-agent switch cards working', () => {
  const crossAgentCard = { hold: 'turn' as const, targetsOtherAgent: true as const }
  expect(queuedMessageCardSendNowAction(crossAgentCard, true, false)).toBeNull()
  expect(queuedMessageCardSendNowAction(crossAgentCard, true, true)).toBeNull()
  expect(queuedMessageCardSendNowAction(crossAgentCard, false, false)).toBe('send')

  const sameAgentAfterSwitch = { hold: 'turn' as const, switchesTo: 'claude' }
  expect(queuedMessageCardSendNowAction(sameAgentAfterSwitch, true, false)).toBe('steer')
  expect(queuedMessageCardSendNowAction(sameAgentAfterSwitch, true, true)).toBe('interrupt')
})

it('projects targetPermissionMode onto switching cards and distinguishes null from omitted undefined', () => {
  const explicitCards = projectQueuedMessageCards(
    [
      message('m1', 0, 'claude', { targetPermissionMode: 'full-access' }),
      message('m2', 1, 'codex', { targetPermissionMode: 'full-access' }),
      message('m3', 2, 'codex', { targetPermissionMode: 'ask' })
    ],
    [],
    { chatAgent: 'claude', agentWorking: true }
  )

  expect(explicitCards.map((card) => card.switchesToPermissionMode)).toEqual([
    undefined,
    'full-access',
    undefined
  ])
  expect(queuedAgentSwitch(explicitCards)).toEqual({
    agent: 'codex',
    messageId: 'm2',
    permissionMode: 'full-access'
  })

  const newHostDefault = projectQueuedMessageCards(
    [message('m4', 0, 'codex', { targetPermissionMode: null })],
    [],
    { chatAgent: 'claude', agentWorking: true }
  )
  expect(newHostDefault[0]?.switchesToPermissionMode).toBeNull()
  expect(queuedAgentSwitch(newHostDefault)).toEqual({
    agent: 'codex',
    messageId: 'm4',
    permissionMode: null
  })

  const olderHostOmitted = projectQueuedMessageCards([message('m5', 0, 'codex')], [], {
    chatAgent: 'claude',
    agentWorking: true
  })
  expect(olderHostOmitted[0]?.switchesToPermissionMode).toBeUndefined()
  expect(queuedAgentSwitch(olderHostOmitted)).toEqual({
    agent: 'codex',
    messageId: 'm5'
  })
})
