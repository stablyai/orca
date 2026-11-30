import { describe, expect, it } from 'vitest'
import { BOT_ITEM_GROUP_ROWS, botItemGroupNextStep } from './bot-item-groups'

describe("a group's Show more", () => {
  it('reads the next closed page when the step would otherwise stop one row short', () => {
    // Desktop: a step shows every loaded row; 50 loaded of 51 would leave "Show 1 more".
    expect(botItemGroupNextStep({ shown: 5, step: 50, loaded: 50, total: 51 })).toEqual({
      shown: 55,
      read: true
    })
    // Phone: five a step; at 45 of 50 loaded, the step's 50 + the 51st row needs the next page.
    expect(
      botItemGroupNextStep({ shown: 45, step: BOT_ITEM_GROUP_ROWS, loaded: 50, total: 51 })
    ).toEqual({ shown: 50, read: true })
  })

  it('reads nothing while the loaded rows cover the step', () => {
    expect(botItemGroupNextStep({ shown: 5, step: 50, loaded: 50, total: 50 }).read).toBe(false)
    expect(
      botItemGroupNextStep({ shown: 40, step: BOT_ITEM_GROUP_ROWS, loaded: 50, total: 120 }).read
    ).toBe(false)
  })
})
