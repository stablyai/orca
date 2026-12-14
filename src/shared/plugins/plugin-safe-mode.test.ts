import { expect, it } from 'vitest'
import { isPluginSafeModeLaunch } from './plugin-safe-mode'

it('turns on only for the exact flag or a truthy ORCA_SAFE_MODE', () => {
  expect(isPluginSafeModeLaunch(['/Orca', '--safe-mode'], {})).toBe(true)
  for (const value of ['1', 'true', ' TRUE ', 'yes', 'on']) {
    expect(isPluginSafeModeLaunch(['/Orca'], { ORCA_SAFE_MODE: value })).toBe(true)
  }
  expect(isPluginSafeModeLaunch(['/Orca'], {})).toBe(false)
  expect(isPluginSafeModeLaunch(['/Orca', '--safe-mode-x', 'safe-mode'], {})).toBe(false)
  for (const value of ['', '0', 'false', 'off', 'no']) {
    expect(isPluginSafeModeLaunch(['/Orca'], { ORCA_SAFE_MODE: value })).toBe(false)
  }
})
