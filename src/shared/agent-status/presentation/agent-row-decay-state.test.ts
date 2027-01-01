import { expect, it } from 'vitest'
import type { AgentStatusEntry } from '../contracts/agent-status-types'
import { resolveAgentStatusIdentity } from '../identity/agent-status-identity'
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

const monitoring = entry({
  agentType: 'claude',
  workingMode: 'monitoring',
  mainAgent: { state: 'done', shellEndWatched: true, stateStartedAt: now - 3 * hour }
})

it('shows a turn held by a watched background shell as working, however long it is quiet', () => {
  expect(resolveAgentRowState(monitoring, now, true)).toBe('working')
  expect(agentRowStateDecaysAfter(monitoring)).toBeUndefined()
})

it('still decays that turn when its paired server went quiet', () => {
  const mirrored = { ...monitoring, mirroredEvidenceReceivedAt: now - hour }
  expect(resolveAgentRowState(mirrored, now, true)).toBe('unverifiable')
  expect(agentRowStateDecaysAfter(mirrored)).toBe(now - hour / 2)
})

it('lets another agent claim the pane once that turn is quiet for too long', () => {
  expect(resolveAgentStatusIdentity({ existing: monitoring, incoming: 'codex', now })).toEqual({
    agentType: 'codex',
    inheritedFromActivePane: false
  })
})

it('keeps a restored hold on a live terminal listed as unverifiable', () => {
  const restored = { ...monitoring, restoredUnconfirmed: true }
  expect(resolveAgentRowState(restored, now, true)).toBe('unverifiable')
  expect(resolveAgentRowState(restored, now, false)).toBe('idle')
})

it('still decays a quiet foreground turn to unverifiable', () => {
  expect(resolveAgentRowState(entry({}), now, true)).toBe('unverifiable')
})
