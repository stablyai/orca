import { expect, it } from 'vitest'
import type { AgentJournalThreadGoal } from '../../../agent-session/journal/agent-session-journal-types'
import { agentSessionThreadGoalElapsedSeconds } from '../../../agent-session/thread-goals/agent-session-thread-goal'
import { stepStructuredAgentGoalClock } from './structured-agent-goal-clock-anchor'

const GOAL: AgentJournalThreadGoal = {
  objective: 'Keep working',
  status: 'active',
  tokenBudget: null,
  tokensUsed: 0,
  timeUsedSeconds: 12,
  createdAt: 1_000,
  updatedAt: 1_000
}

it('keeps provider-continued elapsed monotonic across follow-up turns and clock skew', () => {
  const first = stepStructuredAgentGoalClock({
    key: 'g1',
    hostStartedAt: 95_000,
    now: () => 200_000,
    hostClock: { hostNow: 100_000, receivedAt: 200_000 },
    latch: null
  })
  expect(first.startedAt).toBe(195_000)

  const followUpTurn = stepStructuredAgentGoalClock({
    key: 'g1',
    hostStartedAt: 95_000,
    now: () => 201_000,
    hostClock: { hostNow: 103_000, receivedAt: 201_000 },
    latch: first.latch
  })
  expect(followUpTurn.startedAt).toBe(195_000)
  expect(
    agentSessionThreadGoalElapsedSeconds(GOAL, 201_000, {
      startedAt: followUpTurn.startedAt,
      continues: true
    })
  ).toBe(18)
})

it('uses the first client sighting when an older host has no host clock', () => {
  const first = stepStructuredAgentGoalClock({
    key: 'g1',
    now: () => 200_000,
    hostClock: undefined,
    latch: null
  })
  expect(first.startedAt).toBe(200_000)
  expect(
    stepStructuredAgentGoalClock({
      key: 'g1',
      now: () => 202_000,
      hostClock: undefined,
      latch: first.latch
    }).startedAt
  ).toBe(200_000)
})

it('re-anchors once when a host clock arrives after the goal was first seen', () => {
  const initial = stepStructuredAgentGoalClock({
    key: 'g1',
    hostStartedAt: 100_000,
    now: () => 200_000,
    hostClock: undefined,
    latch: null
  })
  expect(initial.startedAt).toBe(200_000)

  const late = stepStructuredAgentGoalClock({
    key: 'g1',
    hostStartedAt: 100_000,
    now: () => 210_000,
    hostClock: { hostNow: 110_000, receivedAt: 210_000 },
    latch: initial.latch
  })
  expect(late.startedAt).toBe(200_000)
  expect(late.latch).toMatchObject({ firstSeenAt: 210_000, hostNow: 110_000 })
  expect(
    agentSessionThreadGoalElapsedSeconds(GOAL, 210_000, {
      startedAt: late.startedAt,
      continues: true
    })
  ).toBe(22)
})
