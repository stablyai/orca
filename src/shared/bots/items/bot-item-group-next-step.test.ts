import { describe, expect, it } from 'vitest'
import { BOT_ITEM_GROUP_ROWS, botItemGroupNextStep, botItemGroupPageStep } from '../bot-item-groups'

/** The desktop list's Show more on a group with `loaded` of `total` rows read, `shown` drawn. */
function desktop(shown: number, loaded: number, total: number) {
  return botItemGroupNextStep({ shown, step: botItemGroupPageStep(shown, loaded), loaded, total })
}

describe("a group's Show more", () => {
  it('on the desktop, shows the rest of the loaded page before reading another', () => {
    expect(desktop(5, 50, 500)).toEqual({ shown: 50, read: false })
    expect(desktop(50, 50, 500)).toEqual({ shown: 100, read: true })
    expect(desktop(5, 50, 52)).toEqual({ shown: 50, read: false })
    // Back's row near the page's end: the loaded rows left show before any read.
    expect(desktop(48, 50, 500)).toEqual({ shown: 50, read: false })
    expect(desktop(48, 50, 51)).toEqual({ shown: 50, read: true })
  })

  it('reads the next closed page when the step would otherwise stop one row short', () => {
    // Desktop: 50 loaded of 51 would leave "Show 1 more", so the 51st is read and shown.
    expect(desktop(5, 50, 51)).toEqual({ shown: 50, read: true })
    // Phone: five a step; at 45 of 50 loaded, the step's 50 + the 51st row needs the next page.
    expect(
      botItemGroupNextStep({ shown: 45, step: BOT_ITEM_GROUP_ROWS, loaded: 50, total: 51 })
    ).toEqual({ shown: 50, read: true })
  })

  it('on the phone, reads nothing while the loaded rows cover the step', () => {
    expect(
      botItemGroupNextStep({ shown: 40, step: BOT_ITEM_GROUP_ROWS, loaded: 50, total: 120 }).read
    ).toBe(false)
  })
})
