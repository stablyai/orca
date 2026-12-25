import { expect, test } from '@playwright/test'

test('an item page never scrolls sideways, while a long code line scrolls in its own box', async ({
  page
}) => {
  test.setTimeout(90_000)
  await page.goto('/fixtures.html?id=bots/items/BotItemWideContent:openedReply', {
    waitUntil: 'domcontentloaded'
  })
  const reply = page.locator('[data-bot-item-comment-id="e2"]')
  await expect(reply.locator('table')).toBeVisible({ timeout: 60_000 })
  // Only a reply that opened out of the waiting card has this wrapper.
  await expect(reply.locator('.overflow-clip')).toHaveCount(1)

  // 220 is the right sidebar's narrowest.
  for (const width of [220, 340, 720]) {
    const sideways = await page.locator('[data-fixture-panel]').evaluate((panel, panelWidth) => {
      panel.style.width = `${panelWidth}px`
      const past = (element: Element | null): number =>
        element ? element.scrollWidth - element.clientWidth : Number.NaN
      return {
        page: past(panel.querySelector('[data-bot-item-scroll]')),
        code: past(panel.querySelector('[data-native-chat-code-content]'))
      }
    }, width)
    expect(sideways.page, `page at ${width}`).toBe(0)
    expect(sideways.code, `code at ${width}`).toBeGreaterThan(0)
  }
})
