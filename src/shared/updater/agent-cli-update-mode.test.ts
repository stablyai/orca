import { expect, it } from 'vitest'
import { SettingsUpdate } from '../rpc-contract/client-ui/client-settings-params'
import {
  agentCliPolicy,
  effectiveAgentCliUpdateMode,
  agentCliUpdateSettingsForMode,
  resolveAgentCliUpdateMode
} from './agent-cli-update-mode'

it.each([
  [undefined, undefined, 'remind'],
  [true, undefined, 'remind'],
  [false, undefined, 'off'],
  [true, 'off', 'remind'],
  [false, 'auto', 'off'],
  [false, 'remind', 'off'],
  [undefined, 'off', 'off'],
  [true, 'auto', 'auto'],
  [true, 'install', 'remind']
] as const)('resolves legacy %s and mode %s to %s', (legacy, mode, expected) => {
  expect(
    resolveAgentCliUpdateMode({ checkAgentCliUpdates: legacy, agentCliUpdateMode: mode })
  ).toBe(expected)
})

it('keeps CLI update consent and prompt claims outside host writes', () => {
  expect(SettingsUpdate.safeParse({ agentCliUpdateMode: 'auto' }).success).toBe(false)
  expect(SettingsUpdate.safeParse({ agentCliAutoUpdatePromptSeen: true }).success).toBe(false)
})

it.each(['off', 'remind', 'auto'] as const)(
  'preserves personal %s through every managed mode',
  (personal) => {
    const settings = agentCliUpdateSettingsForMode(personal)
    for (const mode of ['off', 'remind', 'auto'] as const) {
      expect(effectiveAgentCliUpdateMode(settings, mode)).toBe(mode)
    }
    expect(effectiveAgentCliUpdateMode(settings, 'pending')).toBe('off')
    expect(effectiveAgentCliUpdateMode(settings, 'member')).toBe(personal)
  }
)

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
