import { describe, expect, it } from 'vitest'
import { SettingsUpdate } from '../rpc-contract/client-ui/client-settings-params'
import {
  projectHostOwnedSettings,
  resolveHostOwnedSetting,
  settingScope
} from './host-owned-settings'

describe('host-owned settings schema and projection', () => {
  it('keeps claudeOAuthUsageEnabled on the host so selected remote servers report and accept it', () => {
    expect(settingScope('claudeOAuthUsageEnabled')).toBe('host')
    expect(resolveHostOwnedSetting({}, 'claudeOAuthUsageEnabled')).toBe(true)
    expect(
      resolveHostOwnedSetting({ claudeOAuthUsageEnabled: false }, 'claudeOAuthUsageEnabled')
    ).toBe(false)

    const projected = projectHostOwnedSettings({ claudeOAuthUsageEnabled: false })
    expect(projected.claudeOAuthUsageEnabled).toBe(false)
    expect(projected.hostSettingWrites).toContain('claudeOAuthUsageEnabled')

    expect(SettingsUpdate.parse({ claudeOAuthUsageEnabled: false })).toEqual({
      claudeOAuthUsageEnabled: false
    })
    expect(() => SettingsUpdate.parse({ claudeOAuthUsageEnabled: 'yes' })).toThrow()
  })
})
