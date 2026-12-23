import { expect, test, type Page } from '@playwright/test'

// The line joining an item's entries hung below the last one, most of all under a wrapped worker line
// once the responding card had gone.
const LAST_ENTRY = {
  replyRunning: { width: 1000, last: '[role=status] [data-item-activity-card]' },
  replyEnded: { width: 1000, last: '[data-bot-item-activity-slot] [role=img]' },
  workerTwoLines: { width: 1000, last: '[data-bot-item-activity-slot] [role=img]' },
  workerNarrow: { width: 400, last: '[data-bot-item-activity-slot] [role=img]' },
  workerOneLine: { width: 1000, last: '[data-bot-item-activity-slot] [role=img]' },
  orcaEventNarrow: { width: 400, last: '[data-bot-item-activity-slot] svg' },
  commentLast: { width: 1000, last: '[data-item-activity-card]' }
}

const open = async (page: Page, scene: string) => {
  await page.goto(`/fixtures.html?id=bots/items/BotItemActivityLineEnd:${scene}&theme=dark`)
  await expect(page.locator('html')).toHaveAttribute('data-fixture-state', 'ready', {
    timeout: 30_000
  })
}

/** The line's painted span, in the page's own pixels. */
const line = (page: Page) =>
  page
    .locator('[data-bot-item-activity-slot]')
    .first()
    .evaluate((slot) => {
      const list = slot.parentElement!
      const style = getComputedStyle(list, '::before')
      const top = list.getBoundingClientRect().top + Number.parseFloat(style.top)
      return { top, bottom: top + Number.parseFloat(style.height) }
    })

for (const [scene, { width, last }] of Object.entries(LAST_ENTRY)) {
  test(`the line reaches the last entry shown and ends there: ${scene}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 720 })
    await open(page, scene)
    const mark = (await page.locator(last).last().boundingBox())!
    const { top, bottom } = await line(page)
    expect(bottom).toBeGreaterThan(top)
    expect(bottom).toBeLessThanOrEqual(mark.y + mark.height)
    // An icon sits in an 18px box; the line meets that box's edge.
    expect(bottom).toBeGreaterThanOrEqual(mark.y - 4)
  })
}

test('a single entry has no line', async ({ page }) => {
  await open(page, 'workerOnly')
  const { top, bottom } = await line(page)
  expect(bottom - top).toBe(0)
})
