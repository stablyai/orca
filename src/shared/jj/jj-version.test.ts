import { describe, expect, it } from 'vitest'
import { isSupportedJjVersion, parseJjVersion } from './jj-version'

describe('parseJjVersion', () => {
  it('reads release, development and distro-suffixed version lines', () => {
    expect(parseJjVersion('jj 0.48.0\n')).toEqual({ major: 0, minor: 48, patch: 0 })
    expect(parseJjVersion('jj 0.48.0-12-gb402bb7c1')).toEqual({ major: 0, minor: 48, patch: 0 })
    expect(parseJjVersion('jj 1.2.13+homebrew')).toEqual({ major: 1, minor: 2, patch: 13 })
  })

  it('rejects output that does not lead with a full jj version', () => {
    expect(parseJjVersion('git version 2.56.1')).toBeNull()
    expect(parseJjVersion('jj 0.48')).toBeNull()
    expect(parseJjVersion('jj 0.48.0.1')).toBeNull()
    expect(parseJjVersion('warning: config\njj 0.48.0\n')).toBeNull()
    expect(parseJjVersion('')).toBeNull()
  })

  it('gates on the minimum supported release numerically, not lexically', () => {
    expect(isSupportedJjVersion({ major: 0, minor: 47, patch: 9 })).toBe(false)
    expect(isSupportedJjVersion({ major: 0, minor: 48, patch: 0 })).toBe(true)
    expect(isSupportedJjVersion({ major: 0, minor: 100, patch: 0 })).toBe(true)
    expect(isSupportedJjVersion({ major: 1, minor: 0, patch: 0 })).toBe(true)
  })
})
