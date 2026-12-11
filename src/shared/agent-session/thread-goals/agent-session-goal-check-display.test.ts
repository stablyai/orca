import { expect, it } from 'vitest'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../lifecycle/provider-switch/agent-session-provider-switch'
import type {
  AgentJournalRenderItem,
  AgentJournalThreadGoal
} from '../journal/agent-session-journal-types'
import { agentSessionGoalCheckDisplay } from './agent-session-goal-check-display'

const GOAL: AgentJournalThreadGoal = {
  objective: 'Keep tests green',
  status: 'active',
  tokenBudget: null,
  tokensUsed: 100,
  timeUsedSeconds: 12,
  createdAt: 1000,
  updatedAt: 1000
}

function goalRow(
  sequence: number,
  goal: AgentJournalThreadGoal
): Pick<AgentJournalRenderItem, 'sequence' | 'body' | 'agentId'> {
  return {
    sequence,
    body: {
      kind: 'status',
      text: goal.objective,
      threadGoal: { state: 'set', goal }
    }
  }
}

function switchDivider(
  sequence: number
): Pick<AgentJournalRenderItem, 'sequence' | 'body' | 'agentId'> {
  return {
    sequence,
    body: {
      kind: 'status',
      text: 'Switched to Claude',
      presentation: AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
    }
  }
}

it('stops scanning at a harness-switched divider instead of showing the pre-switch goal as active', () => {
  const items = [goalRow(1, GOAL), switchDivider(2)]

  // After switching away, main reports null; the pre-switch row must not override it.
  expect(agentSessionGoalCheckDisplay(null, items)).toBeNull()

  // Switching back before sending restores main's reported goal; breaking at the divider preserves it.
  expect(agentSessionGoalCheckDisplay(GOAL, items)).toEqual(GOAL)

  // A new goal set after the switch still wins over the divider and fallback.
  const nextGoal: AgentJournalThreadGoal = { ...GOAL, objective: 'New goal after switch' }
  expect(agentSessionGoalCheckDisplay(null, [...items, goalRow(3, nextGoal)])).toEqual(nextGoal)
})
