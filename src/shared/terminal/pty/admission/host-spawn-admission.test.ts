import { expect, it } from 'vitest'
import {
  applySpawnAdmission,
  createSpawnAdmissionState,
  decideSpawnAdmission,
  resolveSpawnCharge
} from './host-spawn-admission'
import {
  DEFAULT_SPAWN_ADMISSION_LIMITS as limits,
  type SpawnRequestFacts
} from './spawn-admission-contract'

it('never defers a restart whose old terminal is already stopped, even under critical pressure', () => {
  const state = createSpawnAdmissionState(limits, 0)
  const restart: SpawnRequestFacts = {
    clientId: 'desktop',
    declaredIntent: 'user-resume',
    hasAgentSessionClaim: true,
    hasHistorySeed: false,
    deadlineAt: 1_000
  }
  const decide = (facts: SpawnRequestFacts, now: number) =>
    decideSpawnAdmission({
      state,
      facts,
      charge: resolveSpawnCharge(state, facts, limits, now),
      pressure: 'critical',
      mode: { kind: 'normal' },
      limits,
      now
    })
  for (let restarted = 0; restarted < 4; restarted += 1) {
    applySpawnAdmission(state, restart, 'user', limits, 0)
  }

  expect(decide(restart, 0)).toEqual({ kind: 'wait', charge: 'automatic', retryAt: null })
  expect(decide(restart, 1_000)).toEqual({ kind: 'admit', charge: 'automatic' })

  const automatic: SpawnRequestFacts = { ...restart, declaredIntent: 'automatic-restore' }
  expect(decide(automatic, 0)).toEqual({ kind: 'defer', reason: 'pressure' })
  const undeclared: SpawnRequestFacts = { ...restart, declaredIntent: null }
  expect(decide(undeclared, 1_000)).toEqual({ kind: 'refuse_retryable' })
})
