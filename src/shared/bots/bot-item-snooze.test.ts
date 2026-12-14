import { describe, expect, it } from 'vitest'
import { botItemSnoozePresets } from './bot-item-snooze'

describe('botItemSnoozePresets', () => {
  it('lists Monday 9 AM once on a Sunday', () => {
    // Sun Nov 29 2026, 10 AM local time.
    const presets = botItemSnoozePresets(new Date(2026, 10, 29, 10).getTime())
    expect(Object.fromEntries(presets.map((preset) => [preset.id, preset.at]))).toEqual({
      later: new Date(2026, 10, 29, 18).getTime(),
      tomorrow: new Date(2026, 10, 30, 9).getTime()
    })
  })
})
