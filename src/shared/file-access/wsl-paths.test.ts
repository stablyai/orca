import { afterEach, describe, expect, it } from 'vitest'
import { uncRouteKey } from './wsl-paths'

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
}

afterEach(() => {
  if (originalPlatform) {
    Object.defineProperty(process, 'platform', originalPlatform)
  }
})

describe('uncRouteKey', () => {
  it('gives the //host/share spelling git prints on Windows its host lane, but not on POSIX', () => {
    setPlatform('win32')
    expect(uncRouteKey('//NAS/share/repo')).toBe('unc:nas')
    expect(uncRouteKey('\\\\nas\\share\\repo')).toBe('unc:nas')
    expect(uncRouteKey('//wsl.localhost/Ubuntu/home/a')).toBe('wsl:ubuntu')

    setPlatform('linux')
    expect(uncRouteKey('//nas/share/repo')).toBeNull()
  })
})
