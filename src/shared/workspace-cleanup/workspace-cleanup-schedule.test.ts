import { describe, expect, it } from 'vitest'
import {
  nextWorkspaceCleanupScheduleAt,
  normalizeWorkspaceCleanupSchedule
} from './workspace-cleanup-schedule'

const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 11, day, hour, minute).getTime()

describe('host-local cleanup schedule', () => {
  it('collapses missed days into one catch-up and waits until the next local day after completion', () => {
    const schedule = normalizeWorkspaceCleanupSchedule({ mode: 'daily', dailyTime: '03:00' })
    const args = { schedule, startupAt: at(3, 9), startupComplete: false }
    expect(
      nextWorkspaceCleanupScheduleAt({ ...args, now: at(3, 9), lastFinishedAt: at(1, 4) })
    ).toBe(at(3, 9))
    expect(
      nextWorkspaceCleanupScheduleAt({ ...args, now: at(3, 9, 10), lastFinishedAt: at(3, 9, 5) })
    ).toBe(at(4, 3))
    expect(
      nextWorkspaceCleanupScheduleAt({ ...args, now: at(4, 2), lastFinishedAt: at(3, 9, 5) })
    ).toBe(at(4, 3))
  })

  it('runs startup once per process and preserves the legacy startup delay when no schedule was saved', () => {
    const args = {
      now: at(3, 9),
      startupAt: at(3, 9),
      lastFinishedAt: at(2, 10),
      startupComplete: false
    }
    const startup = normalizeWorkspaceCleanupSchedule({ mode: 'startup' })
    expect(nextWorkspaceCleanupScheduleAt({ ...args, schedule: startup })).toBe(at(3, 9, 2))
    expect(
      nextWorkspaceCleanupScheduleAt({ ...args, schedule: startup, startupComplete: true })
    ).toBeNull()
    expect(
      nextWorkspaceCleanupScheduleAt({
        ...args,
        schedule: normalizeWorkspaceCleanupSchedule(undefined)
      })
    ).toBe(at(3, 9, 2))
  })
})
