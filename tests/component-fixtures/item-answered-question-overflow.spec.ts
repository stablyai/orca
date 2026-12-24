import { expect, test } from '@playwright/test'

for (const fixture of ['answeredAskNarrow', 'answeredAskWide', 'answeredAskLongWord']) {
  test(`an answered question stays inside its card, folded and open (${fixture})`, async ({
    page
  }) => {
    test.setTimeout(90_000)
    await page.goto(`/fixtures.html?id=bots/items/BotItemActivityLineEnd:${fixture}`, {
      waitUntil: 'domcontentloaded'
    })
    const card = page.locator('[data-bot-item-comment-id="e4"]')
    const summary = card.locator('button[aria-expanded="false"]')
    await expect(summary).toBeVisible({ timeout: 30_000 })
    const pastPadding = (): Promise<number> =>
      card.evaluate((element) => {
        const text = document.createRange()
        text.selectNodeContents(element)
        const edge =
          element.getBoundingClientRect().right -
          Number.parseFloat(getComputedStyle(element).paddingRight)
        // Clipped text still reports its full rects, so a truncated line is measured by its own box.
        const clipped = element.querySelector('button[aria-expanded="false"] .truncate')
        const right = clipped
          ? clipped.getBoundingClientRect().right
          : Math.max(...[...text.getClientRects()].map((rect) => rect.right))
        return right - edge
      })

    expect(await pastPadding()).toBeLessThanOrEqual(1)
    const question = summary.locator('.truncate')
    expect(await question.evaluate((line) => line.scrollWidth > line.clientWidth)).toBe(true)

    await summary.click()
    await expect(summary).toHaveCount(0)
    expect(await pastPadding()).toBeLessThanOrEqual(1)
  })
}
