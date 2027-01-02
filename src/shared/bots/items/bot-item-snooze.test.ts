import { expect, it } from 'vitest'
import { botItemSnoozePresets } from '#shared/bots/items/bot-item-snooze'

it('keeps Later today at 6 PM before the evening cutoff', () => {
  const now = new Date(2026, 0, 15, 16, 59).getTime()
  expect(botItemSnoozePresets(now)[0]).toEqual({
    id: 'later',
    at: new Date(2026, 0, 15, 18).getTime()
  })
})

it.each([
  new Date(2026, 0, 15, 17),
  new Date(2026, 0, 15, 17, 5, 12, 345),
  new Date(2026, 0, 15, 23, 30)
])('snoozes for exactly three hours from %s', (date) => {
  const now = date.getTime()
  expect(botItemSnoozePresets(now)[0]).toEqual({ id: 'later', at: now + 10_800_000, inHours: 3 })
})
