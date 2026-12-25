import { expect, test, type Locator, type Page } from '@playwright/test'

// Real pointer and keyboard in Chromium: jsdom has no `:focus-visible` heuristic or hover media.
const HEADERS = [
  { fixture: 'sidebar/chrome/SidebarHeader:open', control: 'Workspace options' },
  { fixture: 'sidebar/chrome/SidebarHeader:open', control: 'Add project' },
  { fixture: 'bots/sidebar/BotSidebarSearch:noChildren', control: 'Bot options' }
]

async function openHeader(page: Page, fixture: string, control: string) {
  await page.goto(`/fixtures.html?id=${fixture}`, { waitUntil: 'domcontentloaded' })
  await expect(page.locator('html')).toHaveAttribute('data-fixture-state', 'ready', {
    timeout: 60_000
  })
  const button = page.getByRole('button', { name: control, exact: true }).first()
  const slot = button.locator('xpath=ancestor::div[contains(@class, "transition-opacity")][1]')
  await leaveHeader(page)
  await expect(slot).toHaveCSS('opacity', '0')
  return { button, slot }
}

const leaveHeader = (page: Page): Promise<void> => page.mouse.move(990, 710)

async function clickAndLeave(page: Page, button: Locator, expanded: boolean): Promise<void> {
  await button.click()
  await expect(button).toHaveAttribute('aria-expanded', String(expanded))
  await leaveHeader(page)
}

for (const { fixture, control } of HEADERS) {
  test(`${control} hides once a mouse closes its menu and leaves`, async ({ page }) => {
    test.setTimeout(90_000)
    const { button, slot } = await openHeader(page, fixture, control)
    await clickAndLeave(page, button, true)
    await expect(slot).toHaveCSS('opacity', '1')
    await clickAndLeave(page, button, false)
    // The closing menu hands focus back; hiding must not depend on losing it.
    await expect(button).toBeFocused()
    await expect(slot).toHaveCSS('opacity', '0')
  })

  test(`${control} shows when the keyboard reaches it`, async ({ page }) => {
    test.setTimeout(90_000)
    const { button, slot } = await openHeader(page, fixture, control)
    for (let presses = 0; presses < 20; presses++) {
      await page.keyboard.press('Tab')
      if (await button.evaluate((element) => element === document.activeElement)) {
        break
      }
    }
    await expect(button).toBeFocused()
    await expect(slot).toHaveCSS('opacity', '1')
  })
}
