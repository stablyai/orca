import { expect, it } from 'vitest'
import { agentCliPolicy } from './agent-cli-update-mode'

it('uses the local receipt with inclusive skew and expiry limits only for governed sessions', () => {
  const receivedAt = 10_000_000
  const cloud = { userId: 'u', cloudProfileId: 'c', email: 'u@example.test', linkedAt: 1 }
  const capabilities = {
    flags: { team_settings: true },
    teamPolicy: { orgIds: ['o'], agentCliUpdateMode: 'auto' as const },
    refreshedAt: 1,
    receivedAt,
    refreshedAtSource: 'server' as const
  }
  const auth = { state: 'connected' as const, cloud, capabilities }
  for (const age of [-300_000, 1_800_000]) {
    expect(agentCliPolicy(auth, receivedAt + age)).toBe('auto')
  }
  for (const age of [-300_001, 1_800_001]) {
    expect(agentCliPolicy(auth, receivedAt + age)).toBe('pending')
  }
  expect(
    agentCliPolicy(
      { ...auth, capabilities: { ...capabilities, refreshedAtSource: 'fallback' } },
      receivedAt
    )
  ).toBe('pending')
  expect(agentCliPolicy({ ...auth, capabilities: { ...capabilities, flags: {} } })).toBe('member')
})
