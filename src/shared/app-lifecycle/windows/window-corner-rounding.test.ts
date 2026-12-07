import { describe, expect, it } from 'vitest'
import { hostRoundsWindowCorners } from './window-corner-rounding'

describe('hostRoundsWindowCorners', () => {
  it('squares the card only on a Windows we know rounds no window corners', () => {
    expect(hostRoundsWindowCorners({ platform: 'win32', osRelease: '10.0.19045' })).toBe(false)
    expect(hostRoundsWindowCorners({ platform: 'win32', osRelease: '10.0.22000' })).toBe(true)
    expect(hostRoundsWindowCorners({ platform: 'win32', osRelease: '10.0.22631' })).toBe(true)
    // A release the preload could not read is no reason to drop the card.
    expect(hostRoundsWindowCorners({ platform: 'win32', osRelease: '' })).toBe(true)
    expect(hostRoundsWindowCorners({ platform: 'darwin', osRelease: '24.6.0' })).toBe(true)
    expect(hostRoundsWindowCorners({ platform: 'linux', osRelease: '6.8.0' })).toBe(true)
  })
})
