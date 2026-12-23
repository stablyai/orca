import { describe, expect, it } from 'vitest'
import { SettingsUpdate } from '../rpc-contract/client-ui/client-settings-params'
import {
  projectHostOwnedSettings,
  resolveHostOwnedSetting,
  settingScope
} from './host-owned-settings'

describe('host-owned settings schema and projection', () => {
  it('declares experimentalSlackQuestionCards as host-owned with false default and strict RPC update shape', () => {
    expect(settingScope('experimentalSlackQuestionCards')).toBe('host')
    expect(resolveHostOwnedSetting({}, 'experimentalSlackQuestionCards')).toBe(false)
    expect(
      resolveHostOwnedSetting(
        { experimentalSlackQuestionCards: true },
        'experimentalSlackQuestionCards'
      )
    ).toBe(true)

    const projectedDefault = projectHostOwnedSettings({})
    expect(projectedDefault.experimentalSlackQuestionCards).toBe(false)
    expect(projectedDefault.hostSettingWrites).toContain('experimentalSlackQuestionCards')

    const projectedOn = projectHostOwnedSettings({ experimentalSlackQuestionCards: true })
    expect(projectedOn.experimentalSlackQuestionCards).toBe(true)

    expect(SettingsUpdate.parse({ experimentalSlackQuestionCards: true })).toEqual({
      experimentalSlackQuestionCards: true
    })
    expect(() => SettingsUpdate.parse({ experimentalSlackQuestionCards: 'yes' })).toThrow()
  })
})
