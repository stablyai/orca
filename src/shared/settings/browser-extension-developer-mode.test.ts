import { describe, expect, it } from 'vitest'
import { DEFAULT_GLOBAL_SETTINGS } from './default-global-settings'
import { DESK_CHECKS } from './desktop-settings-field-checks'

describe('browserExtensionsDeveloperMode setting', () => {
  it('defaults to false', () => {
    expect(DEFAULT_GLOBAL_SETTINGS.browserExtensionsDeveloperMode).toBe(false)
  })

  it('validates as a boolean in desktop settings checks', () => {
    expect(DESK_CHECKS.browserExtensionsDeveloperMode(true)).toBe(true)
    expect(DESK_CHECKS.browserExtensionsDeveloperMode(false)).toBe(true)
    expect(DESK_CHECKS.browserExtensionsDeveloperMode('true')).toBe(false)
  })
})
