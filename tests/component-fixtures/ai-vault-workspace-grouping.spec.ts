import { expect, test } from '@playwright/test'

test('regrouping a stationary session row clears and restores its workspace actions', async ({
  page
}) => {
  test.setTimeout(90_000)
  await page.goto('/fixtures.html?id=right-sidebar/ai-vault/panel/AiVaultPanel:sharedDirectory')
  const options = page.getByRole('button', { name: 'Session History view options' })
  const chip = page.getByTitle('Planning', { exact: true })
  const jump = page.getByTestId('ai-vault-session-jump-worktree')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  await expect(jump).toBeEnabled()

  await options.click()
  await page.getByRole('menuitemradio', { name: 'Workspace', exact: true }).click()
  await expect(page.getByText('Unassigned', { exact: true })).toBeVisible()
  await expect(page.getByText('CLI conversation', { exact: true })).toBeVisible()
  await expect(chip).toHaveCount(0)
  await expect(jump).toHaveCount(0)

  await options.click()
  await page.getByRole('menuitemradio', { name: 'Folder', exact: true }).click()
  await expect(chip).toBeVisible()
  await expect(jump).toBeEnabled()
})
