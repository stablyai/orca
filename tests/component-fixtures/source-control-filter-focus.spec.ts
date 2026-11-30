import { expect, test } from '@playwright/test'

for (const layout of ['filterOpen', 'folderCard', 'noGit']) {
  test(`Source Control restores Search focus in the ${layout} header`, async ({ page }) => {
    test.setTimeout(90_000)
    await page.goto(
      `/fixtures.html?id=right-sidebar/source-control/panel/source-control-header:${layout}Standard`,
      { waitUntil: 'domcontentloaded' }
    )
    const search = page.getByTestId('source-control-filter-toggle')
    const input = page.getByTestId('source-control-filter-input')
    await expect(input).toBeFocused({ timeout: 30_000 })
    await input.press('Escape')
    await expect(search).toBeFocused()
    await expect(search).toHaveAccessibleName('Filter: settings')

    await search.press('Enter')
    await expect(input).toBeFocused()
    await page.getByRole('button', { name: 'Clear and close filter' }).click()
    await expect(search).toBeFocused()
    await expect(search).toHaveAccessibleName('Filter files by name')
  })
}
