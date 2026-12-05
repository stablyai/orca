import { expect, it } from 'vitest'
import { selectAntigravityUsageWindow } from './antigravity-usage-metric'
import type { RateLimitBucket } from '../rate-limits/rate-limit-types'

function bucket(id: string, windowMinutes: number, usedPercent: number): RateLimitBucket {
  return { id, name: id, windowMinutes, usedPercent, resetsAt: null, resetDescription: null }
}

const geminiWeekly = bucket('gemini-weekly', 10_080, 45)
const claudeGptWeekly = bucket('3p-weekly', 10_080, 100)
const geminiFiveHour = bucket('gemini-5h', 300, 90)
const claudeGptFiveHour = bucket('3p-5h', 300, 72)
const usage = {
  buckets: [claudeGptWeekly, geminiFiveHour, claudeGptFiveHour, geminiWeekly],
  weekly: claudeGptWeekly,
  session: geminiFiveHour
}

it('defaults to Gemini weekly and follows each explicit metric independently', () => {
  expect(selectAntigravityUsageWindow(usage)).toBe(geminiWeekly)
  expect(selectAntigravityUsageWindow(usage, 'claude-gpt-weekly')).toBe(claudeGptWeekly)
  expect(selectAntigravityUsageWindow(usage, 'five-hour')).toBe(geminiFiveHour)
})

it('falls back to available weekly quota when the requested pool is absent', () => {
  expect(
    selectAntigravityUsageWindow({ ...usage, buckets: [claudeGptWeekly, geminiFiveHour] })
  ).toBe(claudeGptWeekly)
  expect(
    selectAntigravityUsageWindow(
      { buckets: [geminiWeekly], weekly: geminiWeekly, session: null },
      'five-hour'
    )
  ).toBe(geminiWeekly)
  expect(
    selectAntigravityUsageWindow({
      buckets: [geminiFiveHour],
      weekly: null,
      session: geminiFiveHour
    })
  ).toBe(geminiFiveHour)
  expect(selectAntigravityUsageWindow({ weekly: null, session: null })).toBeNull()
})

it('recognizes named weekly pools from snapshots saved before bucket IDs were exposed', () => {
  const { id: _id, ...legacyBucket } = geminiWeekly
  const legacyGemini = { ...legacyBucket, name: 'Gemini Models', group: 'Gemini Models' }
  expect(selectAntigravityUsageWindow({ ...usage, buckets: [legacyGemini, claudeGptWeekly] })).toBe(
    legacyGemini
  )
})
