import { expect, it } from 'vitest'
import { latestExhaustedResetWindow } from './exhausted-reset-window'

const window = (usedPercent: number, windowMinutes: number, resetsAt: number) => ({
  usedPercent,
  windowMinutes,
  resetsAt,
  resetDescription: null
})

it('names the exhausted window that resets last', () => {
  const session = window(100, 300, 1_200_000)
  const weekly = window(100, 10080, 4_320_000)
  expect(latestExhaustedResetWindow([session, weekly])).toBe(weekly)
  expect(latestExhaustedResetWindow([weekly, window(85, 10080, 9_000_000)])).toBe(weekly)
  expect(latestExhaustedResetWindow([window(100, 300, 4_320_000), window(100, 10080, 1_200_000)])?.windowMinutes).toBe(300)
  expect(latestExhaustedResetWindow([window(99, 300, 4_320_000)])).toBeNull()
})
