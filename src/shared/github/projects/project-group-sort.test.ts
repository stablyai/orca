import { afterEach, describe, expect, it, vi } from 'vitest'
import { isIterationCurrent } from './project-group-sort'

describe('isIterationCurrent', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  // Windows Node may ignore runtime TZ changes.
  it.skipIf(process.platform === 'win32')('runs an iteration over the local calendar days', () => {
    const sprint = { startDate: '2026-12-01', duration: 14 }
    vi.useFakeTimers({ toFake: ['Date'] })

    vi.stubEnv('TZ', 'Asia/Seoul')
    vi.setSystemTime(new Date('2026-12-01T08:00:00+09:00'))
    expect(isIterationCurrent(sprint)).toBe(true)

    vi.stubEnv('TZ', 'America/Los_Angeles')
    vi.setSystemTime(new Date('2026-11-30T17:00:00-08:00'))
    expect(isIterationCurrent(sprint)).toBe(false)
  })
})
