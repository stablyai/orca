import { expect, it } from 'vitest'
import { SettingsUpdate } from '../rpc-contract/client-ui/client-settings-params'
import {
  agentCliPolicy,
  effectiveAgentCliUpdateMode,
  agentCliUpdateSettingsForMode,
  nextAgentCliAutoUpdateDefault,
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
  expect(SettingsUpdate.safeParse({ agentCliAutoUpdateDefault: 'on' }).success).toBe(false)
})

const NOW = 1_800_000_000_000
const DAY = 86_400_000
const firstDay = { installedVersion: '1.0.0', startsAt: NOW + DAY }

it.each([
  ['first launch', {}, true, '1.0.0', NOW, firstDay],
  ['malformed first launch', { agentCliAutoUpdateDefault: {} }, true, '1.0.0', NOW, firstDay],
  ['onboarding past a day', firstDay, true, '1.0.0', NOW + 2 * DAY, undefined],
  ['restart within the day', firstDay, false, '1.0.0', NOW + DAY - 1, undefined],
  ['return after a day', firstDay, false, '1.0.0', NOW + DAY, 'on'],
  ['next version', firstDay, false, '1.0.1', NOW + 1, 'on'],
  ['existing user', {}, false, '1.0.0', NOW, 'on'],
  ['clock set back', firstDay, false, '1.0.0', NOW - DAY, { ...firstDay, startsAt: NOW }],
  ['already on', { agentCliAutoUpdateDefault: 'on' }, true, '1.0.1', NOW, undefined],
  ['saved reminders', { agentCliUpdateMode: 'remind' }, false, '1.0.1', NOW, undefined],
  ['older build off', { checkAgentCliUpdates: false }, false, '1.0.1', NOW, undefined]
] as const)('settles the default on %s', (_name, saved, onboardingOpen, version, now, expected) => {
  const settings = 'startsAt' in saved ? { agentCliAutoUpdateDefault: saved } : saved
  expect(nextAgentCliAutoUpdateDefault(settings, onboardingOpen, version, now)).toEqual(expected)
})

it.each([
  [{}, 'auto'],
  [{ checkAgentCliUpdates: true }, 'auto'],
  [{ checkAgentCliUpdates: false }, 'off'],
  [{ agentCliUpdateMode: 'remind', checkAgentCliUpdates: true }, 'remind'],
  [{ agentCliUpdateMode: 'off', checkAgentCliUpdates: false }, 'off'],
  [{ agentCliUpdateMode: 'off', checkAgentCliUpdates: true }, 'remind']
] as const)('lets the default apply only to %j', (choice, expected) => {
  const settings = { ...choice, agentCliAutoUpdateDefault: 'on' }
  expect(resolveAgentCliUpdateMode(settings)).toBe(expected)
  expect(effectiveAgentCliUpdateMode(settings, 'remind')).toBe('remind')
  expect(effectiveAgentCliUpdateMode(settings, 'off')).toBe('off')
  expect(resolveAgentCliUpdateMode({ ...choice, agentCliAutoUpdateDefault: firstDay })).not.toBe(
    'auto'
  )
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

it('pauses a first cloud link with missing or malformed capability evidence', () => {
  const cloud = { userId: 'u', cloudProfileId: 'c', email: 'u@example.test', linkedAt: 1 }
  const auth = { state: 'connected' as const, cloud }
  const capabilities = { flags: {}, refreshedAt: 1, refreshedAtSource: 'fallback' as const }
  expect(agentCliPolicy(auth)).toBe('pending')
  expect(agentCliPolicy({ ...auth, capabilities })).toBe('pending')
  expect(
    agentCliPolicy({ ...auth, capabilities: { ...capabilities, refreshedAtSource: 'server' } })
  ).toBe('member')
  const lastAgentCliLock = {
    profileId: 'p',
    userId: 'u',
    cloudProfileId: 'c',
    mode: 'not_governed' as const
  }
  expect(agentCliPolicy({ ...auth, cloud: { ...cloud, lastAgentCliLock }, capabilities })).toBe(
    'member'
  )
})
