import { expect, it } from 'vitest'
import {
  automationWallClockInputValue,
  parseAutomationWallClockInput
} from './automation-wall-clock-input'

it('interprets the deadline in the schedule zone and rejects skipped wall times', () => {
  const zone = 'America/New_York'
  const minute = Date.UTC(2026, 10, 1, 5, 30)
  expect(automationWallClockInputValue(minute, zone)).toBe('2026-11-01T01:30')
  expect(parseAutomationWallClockInput('2026-11-01T01:30', zone)).toBe(minute)
  expect(parseAutomationWallClockInput('2026-03-08T02:30', zone)).toBeNull()
})
