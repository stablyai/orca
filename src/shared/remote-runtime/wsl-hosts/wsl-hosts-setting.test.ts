import { expect, it } from 'vitest'
import { isWslHostsSettingOn } from './wsl-hosts-setting'

// Graduation: WSL hosts are on unless the user explicitly turned them off.
it('counts the setting on unless it is explicitly false', () => {
  expect(isWslHostsSettingOn({})).toBe(true)
  expect(isWslHostsSettingOn({ experimentalWslHosts: undefined })).toBe(true)
  expect(isWslHostsSettingOn({ experimentalWslHosts: true })).toBe(true)
  expect(isWslHostsSettingOn({ experimentalWslHosts: false })).toBe(false)
  // No settings loaded yet proves nothing, so nothing is turned on.
  expect(isWslHostsSettingOn(null)).toBe(false)
})
