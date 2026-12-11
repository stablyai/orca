import { expect, it } from 'vitest'
import { compareAppVersions, isValidAppVersion, parseCliVersion } from './app-version'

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

it('drops sentence-ending periods after prerelease and build versions in CLI output', () => {
  expect(parseCliVersion('GitHub Copilot CLI 1.0.109.')).toBe('1.0.109')
  expect(parseCliVersion('GitHub Copilot CLI 1.0.109-beta.1.')).toBe('1.0.109-beta.1')
  expect(parseCliVersion('GitHub Copilot CLI 1.0.109-beta.1. Run --help for usage.')).toBe(
    '1.0.109-beta.1'
  )
  expect(parseCliVersion('opencode 2.0.19+abc123.')).toBe('2.0.19+abc123')
  expect(parseCliVersion('tool v1.2.3-rc.1+build.4.')).toBe('1.2.3-rc.1+build.4')
  expect(parseCliVersion('1.2.3.4')).toBeNull()
  expect(parseCliVersion('1.2.3-.')).toBeNull()
  expect(parseCliVersion('1.2.3+.')).toBeNull()
})

it('keeps the version before an ellipsis in CLI output', () => {
  expect(parseCliVersion('1.2.3...')).toBe('1.2.3')
  expect(parseCliVersion('1.2.3-beta.1...')).toBe('1.2.3-beta.1')
  expect(parseCliVersion('node v18.0.0... then 1.2.3')).toBe('18.0.0')
})
