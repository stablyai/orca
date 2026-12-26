import { expect, test } from '@playwright/test'

test('an inline image preview does not open after another pane takes ownership', async ({
  page
}) => {
  await page.goto(
    '/fixtures.html?id=terminal-pane/context-menu/TerminalContextMenu:inlineImageOwner',
    { waitUntil: 'domcontentloaded' }
  )
  const paneA = page.getByRole('button', { name: 'Open pane A menu' })
  const previewItem = page.getByRole('menuitem', { name: 'Preview inline image' })
  const handoff = page.getByLabel('Image handoff')
  const canvasRead = page.getByLabel('Canvas read')
  const dialog = page.getByRole('dialog', { name: 'Terminal image' })

  await paneA.click()
  await previewItem.focus()
  // Switch in the same renderer task, before Radix fires its close autofocus callback.
  await previewItem.evaluate((item) => {
    if (!(item instanceof HTMLElement)) {
      throw new Error('Expected an HTML menu item')
    }
    item.click()
    const otherPane = document.querySelector<HTMLButtonElement>('[data-testid="activate-pane-b"]')
    if (!otherPane) {
      throw new Error('Missing pane B fixture control')
    }
    otherPane.click()
  })
  await expect(handoff).toHaveText('released')
  await expect(canvasRead).toHaveText('false')
  await expect(dialog).toHaveCount(0)
  await expect(paneA).not.toBeFocused()
})

test('an inline image preview still opens in the same pane and dismisses with Escape', async ({
  page
}) => {
  await page.goto(
    '/fixtures.html?id=terminal-pane/context-menu/TerminalContextMenu:inlineImageOwner',
    { waitUntil: 'domcontentloaded' }
  )
  const paneA = page.getByRole('button', { name: 'Open pane A menu' })
  const previewItem = page.getByRole('menuitem', { name: 'Preview inline image' })
  const handoff = page.getByLabel('Image handoff')
  const dialog = page.getByRole('dialog', { name: 'Terminal image' })

  await paneA.click()
  await previewItem.click()
  await expect(handoff).toHaveText('released')
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(paneA).toBeFocused()
})

test('Escape dismisses the menu without retaining an unselected image', async ({ page }) => {
  await page.goto(
    '/fixtures.html?id=terminal-pane/context-menu/TerminalContextMenu:inlineImageOwner',
    { waitUntil: 'domcontentloaded' }
  )
  const paneA = page.getByRole('button', { name: 'Open pane A menu' })
  const previewItem = page.getByRole('menuitem', { name: 'Preview inline image' })

  await paneA.click()
  await previewItem.focus()
  await page.keyboard.press('Escape')
  await expect(previewItem).toHaveCount(0)
  await expect(page.getByLabel('Image handoff')).toHaveText('idle')
  await expect(page.getByRole('dialog', { name: 'Terminal image' })).toHaveCount(0)
  await expect(paneA).toBeFocused()
})
