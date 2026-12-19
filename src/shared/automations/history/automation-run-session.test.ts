import { describe, expect, it } from 'vitest'
import {
  closesPreviousRunSessions,
  decideRunSessionClose,
  exactRunSessionDurationPart,
  nextRunSessionState,
  resolveRunSessionClose
} from './automation-run-session'

const HOUR = 3_600_000

describe('run session close decision', () => {
  it('closes on the idle and waiting timers, never after someone typed, and survives a restart', () => {
    const policy = resolveRunSessionClose({ waitingMinutes: 5 * 24 * 60 }, { idleMinutes: 120 })
    const idle = nextRunSessionState(
      { phase: 'working', since: 0 },
      { phase: 'idle', since: HOUR, typedByUser: false },
      HOUR
    )
    expect(decideRunSessionClose(idle, policy, 2 * HOUR, false)).toEqual({
      close: false,
      closesAt: 3 * HOUR
    })
    // After a restart the agent reports nothing yet: the persisted start still counts.
    const restored = nextRunSessionState(
      idle,
      { phase: null, since: null, typedByUser: false },
      3 * HOUR
    )
    expect(decideRunSessionClose(restored, policy, 3 * HOUR, false)).toEqual({
      close: true,
      reason: 'idle'
    })
    expect(decideRunSessionClose(restored, policy, 3 * HOUR, true).close).toBe(false)
    // Idle again after a turn between two checks: the timer counts from the new idle start.
    const reentered = nextRunSessionState(
      idle,
      { phase: 'idle', since: 2.5 * HOUR, typedByUser: false },
      2.5 * HOUR
    )
    expect(decideRunSessionClose(reentered, policy, 3 * HOUR, false).close).toBe(false)

    const waiting = nextRunSessionState(
      restored,
      { phase: 'waiting', since: 3 * HOUR, typedByUser: false },
      3 * HOUR
    )
    expect(decideRunSessionClose(waiting, policy, 100 * HOUR, false).close).toBe(false)
    expect(decideRunSessionClose(waiting, policy, 123 * HOUR, false)).toEqual({
      close: true,
      reason: 'waiting'
    })

    const typed = nextRunSessionState(
      waiting,
      { phase: 'waiting', since: 3 * HOUR, typedByUser: true },
      4 * HOUR
    )
    const later = nextRunSessionState(
      typed,
      { phase: 'idle', since: 5 * HOUR, typedByUser: false },
      5 * HOUR
    )
    expect(later.phase).toBe('interactive')
    expect(decideRunSessionClose(later, policy, 1000 * HOUR, false).close).toBe(false)

    expect(exactRunSessionDurationPart(1.5 * HOUR)).toEqual({ value: 90, unit: 'minute' })
    expect(exactRunSessionDurationPart(120 * HOUR)).toEqual({ value: 5, unit: 'day' })

    const never = resolveRunSessionClose({ idleMinutes: 0 }, undefined)
    expect(decideRunSessionClose(idle, never, 1000 * HOUR, false).close).toBe(false)
  })
})

describe('closing earlier run sessions when a new run starts', () => {
  it('leaves one still working and closes one idle or waiting', () => {
    const automation = { reuseSession: false }
    expect(closesPreviousRunSessions(automation, { phase: 'working', since: 0 })).toBe(false)
    expect(closesPreviousRunSessions(automation, { phase: 'idle', since: 0 })).toBe(true)
    expect(closesPreviousRunSessions(automation, { phase: 'waiting', since: 0 })).toBe(true)
  })
})
