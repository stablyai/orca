import { expect, it } from 'vitest'
import { SettingsUpdate } from '../rpc-contract/client-ui/client-settings-params'
import { resolveAgentCliUpdateMode } from './agent-cli-update-mode'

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

it('rejects desktop scope and notice preferences on paired hosts', () => {
  expect(SettingsUpdate.safeParse({ agentCliAutoUpdateScope: 'connected' }).success).toBe(false)
  expect(SettingsUpdate.safeParse({ agentCliAutoUpdateNotifyDismissed: true }).success).toBe(false)
})
