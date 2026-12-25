import { expect, test } from '@playwright/test'

test('Cmd+J opens an unbound search for a closed chat and cancellation leaves the current chat intact', async ({
  page
}) => {
  await page.goto(
    '/fixtures.html?id=worktree-jump/WorktreeJumpPalette:sessionHistorySearch&theme=dark',
    { waitUntil: 'domcontentloaded' }
  )
  await page.waitForFunction(
    () => document.documentElement.dataset.fixtureState === 'ready',
    undefined,
    { timeout: 30_000 }
  )
  const input = page.locator('[cmdk-input]')
  await expect(input).toHaveValue('roadmap')
  const history = page.getByRole('option', { name: /Search Session History for/ })
  await expect(history).toBeVisible()
  await expect(page.getByRole('option').last()).toContainText('Search Session History')
  await input.fill('')
  await expect(history).toHaveCount(0)
  await input.fill('only-history-token')
  // No open tab/workspace matches: the normal typed layout still places the action last.
  await expect(history).toContainText('only-history-token')
  await expect(page.getByRole('option').last()).toContainText('only-history-token')
  await input.fill('roadmap')
  await expect(history).toContainText('roadmap')
  // Keyboard selection uses the same extra-row selection action as clicking it.
  const count = await page.getByRole('option').count()
  for (
    let index = 0;
    index < count && (await history.getAttribute('aria-selected')) !== 'true';
    index += 1
  ) {
    await input.press('ArrowDown')
  }
  await expect(history).toHaveAttribute('aria-selected', 'true')
  await input.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Agent Session History' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('textbox', { name: 'Search sessions' })).toHaveValue('roadmap')
  // The synthetic closed chat lives outside the active workspace; the fixture only returns it for this host's unbound search.
  const archived = dialog.getByText('Archived roadmap review', { exact: true })
  await expect(archived).toBeVisible()
  // Browse retains the usual session actions, unlike the /resume picker. A title click expands details instead of resuming the caller chat.
  await expect(dialog.getByRole('button', { name: 'More Session Actions' })).toBeVisible()
  const details = dialog.getByTestId('ai-vault-session-toggle-details')
  await expect(details).toHaveAttribute('aria-expanded', 'false')
  await archived.click()
  await expect(details).toHaveAttribute('aria-expanded', 'true')
  await expect(dialog).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute(
    'data-fixture-history-origin',
    'wt-cn:tab-chat-cn'
  )
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(page.locator('html')).toHaveAttribute(
    'data-fixture-history-origin',
    'wt-cn:tab-chat-cn'
  )
})
