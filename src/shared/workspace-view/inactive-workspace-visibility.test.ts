import { describe, expect, it } from 'vitest'
import {
  DEFAULT_INACTIVE_WORKSPACE_DAYS,
  inactiveWorkspaceClock,
  isIdleLongerThan,
  normalizeInactiveWorkspaceDays,
  workspaceIdleMs
} from './inactive-workspace-visibility'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const NOW = Date.UTC(2026, 11, 8, 12)

describe('workspaceIdleMs', () => {
  it('measures from the last active time', () => {
    expect(workspaceIdleMs({ lastActiveAt: NOW - 8 * DAY, inUse: false, now: NOW })).toBe(8 * DAY)
  })

  it('reads a workspace in use as not idle', () => {
    expect(workspaceIdleMs({ lastActiveAt: NOW - 8 * DAY, inUse: true, now: NOW })).toBeNull()
  })

  it.each([undefined, null, 0, -1, Number.NaN])('reads %s as unknown', (lastActiveAt) => {
    expect(workspaceIdleMs({ lastActiveAt, inUse: false, now: NOW })).toBeNull()
  })

  it('counts a visit newer than the last activity', () => {
    expect(
      workspaceIdleMs({
        lastActiveAt: NOW - 8 * DAY,
        lastVisitedAt: NOW - DAY,
        inUse: false,
        now: NOW
      })
    ).toBe(DAY)
  })

  it('keeps a row whose activity time is unknown, even with an old visit', () => {
    expect(
      workspaceIdleMs({ lastActiveAt: 0, lastVisitedAt: NOW - 20 * DAY, inUse: false, now: NOW })
    ).toBeNull()
  })

  it('never goes negative when the host clock is ahead', () => {
    expect(workspaceIdleMs({ lastActiveAt: NOW + HOUR, inUse: false, now: NOW })).toBe(0)
  })
})

describe('isIdleLongerThan', () => {
  it('keeps a row at exactly the threshold and hides it one millisecond later', () => {
    expect(isIdleLongerThan(7 * DAY, 7)).toBe(false)
    expect(isIdleLongerThan(7 * DAY + 1, 7)).toBe(true)
  })

  it('keeps a row whose idle time is unknown', () => {
    expect(isIdleLongerThan(null, 7)).toBe(false)
  })
})

describe('normalizeInactiveWorkspaceDays', () => {
  it('keeps a listed choice', () => {
    expect(normalizeInactiveWorkspaceDays(14)).toBe(14)
  })

  it.each([5, 0, -1, Number.NaN, '7', undefined, null, 3.5, 1e9])(
    'reads %s as the default',
    (value) => {
      expect(normalizeInactiveWorkspaceDays(value)).toBe(DEFAULT_INACTIVE_WORKSPACE_DAYS)
    }
  )
})

describe('inactiveWorkspaceClock', () => {
  it('is 0 while the filter is off', () => {
    expect(inactiveWorkspaceClock(false, NOW)).toBe(0)
  })

  it('holds within an hour and advances on the next', () => {
    expect(inactiveWorkspaceClock(true, NOW + HOUR - 1)).toBe(inactiveWorkspaceClock(true, NOW))
    expect(inactiveWorkspaceClock(true, NOW + HOUR)).toBeGreaterThan(
      inactiveWorkspaceClock(true, NOW)
    )
  })
})
