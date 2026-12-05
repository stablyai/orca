import { expect, test, type Page } from '@playwright/test'

const FIXTURE = 'terminal-pane/account-restart/CodexRestartChip'
const LONG_DESTINATION = 'another.long.account.label.for.billing@operations.example.org'
const LONG_DESTINATION_PATTERN =
  /another\.long\.account\.label\.for\.billing@operations\.example\.org/

async function openRestartPrompt(page: Page, fixture: string) {
  await page.goto(`/fixtures.html?id=${FIXTURE}:${fixture}&theme=dark`)
  await expect(page.locator('html')).toHaveAttribute('data-fixture-state', 'ready', {
    timeout: 30_000
  })
  return page.getByRole('dialog')
}

for (const [locale, suffix] of [
  ['en', 'En'],
  ['de', 'De'],
  ['ru', 'Ru'],
  ['tr', 'Tr']
]) {
  test(`a long destination has room to display and stays accessible in ${locale}`, async ({
    page
  }) => {
    const dialog = await openRestartPrompt(page, `narrowLongDestination${suffix}`)
    await expect(page.locator(`[lang="${locale}"]`).filter({ has: dialog })).toBeVisible()
    expect((await dialog.boundingBox())?.width).toBe(360)
    await expect(dialog).toHaveAccessibleDescription(LONG_DESTINATION_PATTERN)

    const account = dialog.getByText(LONG_DESTINATION, { exact: true })
    await expect(account).toBeVisible()
    await expect(account).toHaveAttribute('title', LONG_DESTINATION)
    const bounds = await account.evaluate((element) => {
      const sentence = element.parentElement!
      const card = sentence.parentElement!
      const label = element.getBoundingClientRect()
      return {
        left: label.left,
        right: label.right,
        width: label.width,
        card: {
          left: card.getBoundingClientRect().left,
          right: card.getBoundingClientRect().right
        },
        availableWidth: sentence.clientWidth,
        fullLabelWidth: element.scrollWidth
      }
    })
    expect(bounds.left).toBeGreaterThanOrEqual(bounds.card.left)
    expect(bounds.right).toBeLessThanOrEqual(bounds.card.right)
    expect(bounds.width).toBeGreaterThanOrEqual(bounds.availableWidth - 1)
    expect(bounds.fullLabelWidth).toBeGreaterThan(bounds.width)
  })
}

test('the English instruction with an ordinary address fits on one line', async ({ page }) => {
  const dialog = await openRestartPrompt(page, 'accountSwitchedNarrow')
  const { height, lineHeight } = await dialog.evaluate((element) => {
    const body = document.getElementById(element.getAttribute('aria-describedby')!)!
    return {
      height: body.getBoundingClientRect().height,
      lineHeight: Number.parseFloat(getComputedStyle(body).lineHeight)
    }
  })
  expect(height).toBeLessThanOrEqual(lineHeight + 1)
})
