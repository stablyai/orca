import { describe, expect, it } from 'vitest'
import { PERF_NOTICE_IDS, isPerfNoticeOff, withPerfNoticeOff } from './perf-notice-settings'

describe('perf notice settings ids', () => {
  it('includes memory-pressure alongside the disk notices', () => {
    expect(PERF_NOTICE_IDS).toContain('memory-pressure')
    expect(PERF_NOTICE_IDS).toContain('disk-almost-full')
  })

  it('persists a memory-pressure opt-out and turning it back on', () => {
    const settings = { perfNoticesOff: ['disk-almost-full', 'some-future-notice'] }
    expect(isPerfNoticeOff(settings, 'memory-pressure')).toBe(false)

    const off = withPerfNoticeOff(settings, 'memory-pressure', true)
    expect(isPerfNoticeOff({ perfNoticesOff: off }, 'memory-pressure')).toBe(true)
    // Unknown ids from a newer build survive, so a downgrade does not lose opt-outs.
    expect(off).toContain('some-future-notice')
    expect(off).toContain('disk-almost-full')

    const on = withPerfNoticeOff({ perfNoticesOff: off }, 'memory-pressure', false)
    expect(isPerfNoticeOff({ perfNoticesOff: on }, 'memory-pressure')).toBe(false)
    expect(on).toEqual(['disk-almost-full', 'some-future-notice'])
  })

  it('does not duplicate the id when turning it off twice', () => {
    const once = withPerfNoticeOff(undefined, 'memory-pressure', true)
    expect(withPerfNoticeOff({ perfNoticesOff: once }, 'memory-pressure', true)).toEqual([
      'memory-pressure'
    ])
  })
})
