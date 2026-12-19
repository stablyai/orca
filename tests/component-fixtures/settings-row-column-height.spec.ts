import { expect, test } from '@playwright/test'

// In a narrow pane the PR Updates row lays SettingsRow out as a column. The label block there must
// be exactly as tall as its text; any extra height is blank space between the label and its control.
test('a settings row label keeps its text height when the row is a column', async ({ page }) => {
  await page.goto('/fixtures.html?id=settings/source-control/PRAutoRefreshSetting:narrow')
  await expect(page.locator('html')).toHaveAttribute('data-fixture-state', 'ready')
  await page.evaluate(() => document.fonts.ready)

  const rows = await page
    .locator('#component-fixture-frame [data-settings-row]')
    .evaluateAll((elements) =>
      elements.flatMap((row) => {
        const label = row.firstElementChild
        if (row.children.length !== 2 || !label?.querySelector('label')) {
          return []
        }
        const parts = [...label.children].map((child) => child.getBoundingClientRect())
        const textHeight = Math.max(...parts.map((part) => part.bottom)) - parts[0].top
        return [
          {
            direction: getComputedStyle(row).flexDirection,
            slack: Math.round(label.getBoundingClientRect().height - textHeight)
          }
        ]
      })
    )

  expect(rows).toEqual([{ direction: 'column', slack: 0 }])
})
