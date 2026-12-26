import { expect, it } from 'vitest'
import { isFreshNonDoneAgentStatus } from '../contracts/agent-status-freshness'
import type { AgentStatusEntry } from '../contracts/agent-status-types'
import { agentRowStateDecaysAfter, resolveAgentRowState } from './agent-row-decay-state'

const now = 1_800_000_000_000
const hour = 60 * 60 * 1000

function entry(overrides: Partial<AgentStatusEntry>): AgentStatusEntry {
  return {
    state: 'working',
    prompt: '',
    updatedAt: now - 3 * hour,
    stateStartedAt: now - 3 * hour,
    paneKey: 'tab:leaf',
    stateHistory: [],
    ...overrides
  }
}

it('shows a turn held only by background shells as working, however long it is quiet', () => {
  const monitoring = entry({
    workingMode: 'monitoring',
    mainAgent: { state: 'done', stateStartedAt: now - 3 * hour }
  })
  expect(resolveAgentRowState(monitoring, now, true)).toBe('working')
  expect(agentRowStateDecaysAfter(monitoring)).toBeUndefined()
})

it('keeps identity admission bounded by age for the same quiet hold', () => {
  const monitoring = entry({
    workingMode: 'monitoring',
    mainAgent: { state: 'done', stateStartedAt: now - 3 * hour }
  })
  expect(isFreshNonDoneAgentStatus(monitoring, now)).toBe(false)
})

it('still decays a restored hold that no hook has confirmed', () => {
  const restored = entry({
    workingMode: 'monitoring',
    mainAgent: { state: 'done', stateStartedAt: now - 3 * hour },
    restoredUnconfirmed: true
  })
  expect(resolveAgentRowState(restored, now, true)).toBe('idle')
})

it('still decays a quiet foreground turn to unverifiable', () => {
  expect(resolveAgentRowState(entry({}), now, true)).toBe('unverifiable')
})
