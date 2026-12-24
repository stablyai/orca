import { describe, expect, it } from 'vitest'
import {
  MAIN_RELEASE_REPO,
  WINDOWS_ARM64_UPDATE_CHANNEL,
  WINDOWS_X64_UPDATE_CHANNEL,
  getReleaseRepoForChannel,
  getUpdateManifestNamesForPlatform,
  getVersionChannel,
  hasDedicatedReleaseRepo,
  hasInstallableArtifactForPlatform,
  isReleaseChannel,
  parseDevBuildStamp
} from './release-channel'

// The daily channel was retired; installs and settings from that era must degrade to the main release feed.
describe('retired daily release channel', () => {
  const legacyDailyVersion = '1.4.178-daily.202611281200'

  it('rejects a persisted daily override', () => {
    expect(isReleaseChannel('daily')).toBe(false)
    expect(isReleaseChannel('rc')).toBe(true)
  })

  it('routes an installed daily build to the main repo as a prerelease', () => {
    const channel = getVersionChannel(legacyDailyVersion)
    expect(channel).toBe('rc')
    expect(channel && hasDedicatedReleaseRepo(channel)).toBe(false)
    expect(parseDevBuildStamp(legacyDailyVersion)).toBeNull()
    expect(getReleaseRepoForChannel(channel ?? 'stable')).toBe(MAIN_RELEASE_REPO)
  })

  it('still classifies the remaining dev channels', () => {
    expect(getVersionChannel('1.4.178-hourly.202611281200')).toBe('hourly')
    expect(getVersionChannel('v1.4.178-adhoc.20261128120000')).toBe('adhoc')
  })
})

describe('Windows bridge update manifests', () => {
  it('routes Windows main-repo channels to stable*.yml while preserving dev channels, macOS, and Linux', () => {
    expect(WINDOWS_X64_UPDATE_CHANNEL).toBe('stable')
    expect(WINDOWS_ARM64_UPDATE_CHANNEL).toBe('stable-arm64')

    expect(getUpdateManifestNamesForPlatform('win32', 'x64')).toEqual(['stable.yml'])
    expect(getUpdateManifestNamesForPlatform('win32', 'x64', 'stable')).toEqual(['stable.yml'])
    expect(getUpdateManifestNamesForPlatform('win32', 'x64', 'rc')).toEqual(['stable.yml'])
    expect(getUpdateManifestNamesForPlatform('win32', 'arm64')).toEqual(['stable-arm64.yml'])
    expect(getUpdateManifestNamesForPlatform('win32', 'arm64', 'rc')).toEqual(['stable-arm64.yml'])
    expect(getUpdateManifestNamesForPlatform('win32')).toEqual(['stable.yml', 'stable-arm64.yml'])

    // Unsigned dev repos (orca-hourly / orca-adhoc) continue publishing latest.yml.
    expect(getUpdateManifestNamesForPlatform('win32', 'x64', 'hourly')).toEqual(['latest.yml'])
    expect(getUpdateManifestNamesForPlatform('win32', 'x64', 'adhoc')).toEqual(['latest.yml'])

    expect(getUpdateManifestNamesForPlatform('darwin', 'arm64')).toEqual(['latest-mac.yml'])
    expect(getUpdateManifestNamesForPlatform('linux', 'x64')).toEqual(['latest-linux.yml'])
    expect(getUpdateManifestNamesForPlatform('linux', 'arm64')).toEqual(['latest-linux-arm64.yml'])
    expect(getUpdateManifestNamesForPlatform('linux')).toEqual([
      'latest-linux.yml',
      'latest-linux-arm64.yml'
    ])
  })

  it('accepts stable*.yml and pre-bridge latest*.yml for Windows main-repo installability and latest.yml for dev channels', () => {
    expect(hasInstallableArtifactForPlatform('win32', ['latest-mac.yml'], 'x64', 'stable')).toBe(
      false
    )
    expect(hasInstallableArtifactForPlatform('win32', ['latest.yml'], 'x64', 'stable')).toBe(true)
    expect(hasInstallableArtifactForPlatform('win32', ['stable.yml'], 'x64', 'stable')).toBe(true)
    expect(hasInstallableArtifactForPlatform('win32', ['stable.yml'], 'x64', 'rc')).toBe(true)
    expect(hasInstallableArtifactForPlatform('win32', ['latest.yml'], 'arm64', 'stable')).toBe(
      false
    )
    expect(
      hasInstallableArtifactForPlatform('win32', ['latest-arm64.yml'], 'arm64', 'stable')
    ).toBe(true)
    expect(
      hasInstallableArtifactForPlatform('win32', ['stable-arm64.yml'], 'arm64', 'stable')
    ).toBe(true)
    expect(hasInstallableArtifactForPlatform('win32', ['latest.yml'], 'x64', 'hourly')).toBe(true)
    expect(hasInstallableArtifactForPlatform('win32', ['latest.yml'], 'x64', 'adhoc')).toBe(true)
  })
})
