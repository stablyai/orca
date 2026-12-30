import { describe, expect, it } from 'vitest'
import type { AgentStatusObservation } from './agent-status-observation'
import { agentStatusLastActivityAt, withMirroredEvidenceReceipt } from './agent-status-freshness'

function hookObservation(observedAt: number): AgentStatusObservation {
  return { origin: 'hook', authorityId: 'host', incarnation: 1, revision: 1, observedAt }
}

describe('agentStatusLastActivityAt', () => {
  it('keeps the last hook as activity after a renewal, even once the shell watch is lost', () => {
    const renewed = {
      agentType: 'claude' as const,
      state: 'working' as const,
      workingMode: 'monitoring' as const,
      mainAgent: { state: 'done' as const, shellEndWatched: true },
      observation: hookObservation(1_000),
      evidenceObservedAt: 1_801_000
    }
    expect(agentStatusLastActivityAt(renewed, 1_000)).toBe(1_000)
    // The transcript became unreadable: the watch drops, no hook arrived.
    const unwatched = { ...renewed, mainAgent: { state: 'done' as const } }
    expect(agentStatusLastActivityAt(unwatched, 1_000)).toBe(1_000)
  })

  it('dates a mirrored hold by this machine receipt of its last hook, whatever the host clock says', () => {
    const hostAhead = 9_000_000
    const first = withMirroredEvidenceReceipt(
      {
        updatedAt: hostAhead,
        evidenceObservedAt: hostAhead,
        observation: hookObservation(hostAhead)
      },
      undefined,
      5_000
    )
    expect(agentStatusLastActivityAt(first, first.updatedAt)).toBe(5_000)
    // A renewal moves only the evidence clock: fresher, but no newer activity.
    const renewed = withMirroredEvidenceReceipt(
      { ...first, evidenceObservedAt: hostAhead + 900_000 },
      first,
      6_000
    )
    expect(renewed.mirroredEvidenceReceivedAt).toBe(6_000)
    expect(agentStatusLastActivityAt(renewed, renewed.updatedAt)).toBe(5_000)
    // A new hook is new activity.
    const next = withMirroredEvidenceReceipt(
      {
        ...renewed,
        evidenceObservedAt: hostAhead + 1_000_000,
        observation: hookObservation(hostAhead + 1_000_000)
      },
      renewed,
      7_000
    )
    expect(agentStatusLastActivityAt(next, next.updatedAt)).toBe(7_000)
  })
})
