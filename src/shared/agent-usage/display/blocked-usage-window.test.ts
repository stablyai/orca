import { expect, it } from 'vitest'
import { getBlockingUsageWindow, getEffectiveUsedPercent } from './blocked-usage-window'

const window = (usedPercent: number, resetsAt: number | null) => ({
  usedPercent,
  windowMinutes: 300,
  resetsAt,
  resetDescription: null
})

it('treats a fresh window as spent while a stacked sibling is exhausted, freeing on the latest reset', () => {
  const session = window(0, 1_000)
  const weekly = window(100, 9_000)
  const monthly = window(99.6, 5_000)

  expect(getBlockingUsageWindow([session, weekly, monthly])).toBe(weekly)
  expect(getEffectiveUsedPercent(session, [session, weekly])).toBe(100)
  expect(getBlockingUsageWindow([session, window(99.4, 9_000), null])).toBeNull()
  expect(getEffectiveUsedPercent(session, [session, window(99.4, 9_000)])).toBe(0)
})
