import { expect, it } from 'vitest'
import { compareAppVersions, isValidAppVersion } from './app-version'

it('orders prereleases by SemVer precedence without rounding legacy numeric identifiers', () => {
  expect(compareAppVersions('v4.2.0-rc.A.10', '4.2.0-rc.a.9')).toBeLessThan(0)
  expect(compareAppVersions('4.2.0-rc.9007199254740992', '4.2.0-rc.9007199254740993')).toBeLessThan(
    0
  )
  expect(compareAppVersions('04.2.0+local', '4.2.0+other')).toBe(0)
})

it('rejects empty dot-separated prerelease and build identifiers', () => {
  expect(isValidAppVersion('1.0.109-beta.1')).toBe(true)
  expect(isValidAppVersion('1.0.109-beta.1+build.4')).toBe(true)
  expect(isValidAppVersion('1.0.109-beta.1.')).toBe(false)
  expect(isValidAppVersion('1.0.109-.beta')).toBe(false)
  expect(isValidAppVersion('1.0.109-beta..1')).toBe(false)
  expect(isValidAppVersion('1.0.109+build.')).toBe(false)
  expect(isValidAppVersion('1.0.109+.build')).toBe(false)
  expect(isValidAppVersion('1.0.109+build..1')).toBe(false)
})
