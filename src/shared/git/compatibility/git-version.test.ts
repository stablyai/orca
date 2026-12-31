import { describe, expect, it } from 'vitest'
import { isSupportedGitVersion, parseGitVersion } from './git-version'

describe('parseGitVersion', () => {
  it('reads the version shapes Git prints on macOS, Windows and WSL', () => {
    expect(parseGitVersion('git version 2.23.0 (Apple Git-126)')).toEqual({
      version: '2.23.0',
      major: 2,
      minor: 23
    })
    expect(parseGitVersion('git version 2.43.0.windows.1')).toEqual({
      version: '2.43.0.windows.1',
      major: 2,
      minor: 43
    })
    expect(parseGitVersion('2.25')).toEqual({ version: '2.25', major: 2, minor: 25 })
    expect(parseGitVersion('git version 3.0.0')).toEqual({ version: '3.0.0', major: 3, minor: 0 })
    expect(parseGitVersion('not a version')).toBeNull()
    expect(parseGitVersion(undefined)).toBeNull()
  })
})

describe('isSupportedGitVersion', () => {
  const supported = (versionText: string): boolean => {
    const version = parseGitVersion(versionText)
    return version !== null && isSupportedGitVersion(version)
  }

  it('keeps 2.25 as the baseline while accepting newer versions', () => {
    expect(supported('git version 2.24.4')).toBe(false)
    expect(supported('git version 2.25.0')).toBe(true)
    expect(supported('git version 2.25.0.windows.1')).toBe(true)
    expect(supported('git version 3.0.0')).toBe(true)
  })
})
