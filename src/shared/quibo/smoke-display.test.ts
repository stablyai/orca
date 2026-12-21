import { describe, expect, it } from 'vitest'
import { readSmokeDisplayConfig, smokeDisplayPath } from './smoke-display'

describe('smoke display paths', () => {
  it('hides only the home prefix, on whole path segments, for POSIX and Windows homes', () => {
    const posix = { homeDir: '/Users/jane' }
    expect(smokeDisplayPath('/Users/jane/orca', posix)).toBe('/Users/smoke/orca')
    expect(smokeDisplayPath('/Users/janet/orca', posix)).toBe('/Users/janet/orca')
    expect(smokeDisplayPath('C:\\Users\\jane\\orca', { homeDir: 'C:\\Users\\jane' })).toBe(
      '/Users/smoke\\orca'
    )
  })

  it('leaves paths alone unless the smoke env var is exactly 1', () => {
    expect(readSmokeDisplayConfig({ HOME: '/Users/jane' })).toBeNull()
    expect(readSmokeDisplayConfig({ HOME: '/Users/jane', QUIBO_SMOKE_DISPLAY: '0' })).toBeNull()
    expect(smokeDisplayPath('/Users/jane/orca', null)).toBe('/Users/jane/orca')
  })
})
