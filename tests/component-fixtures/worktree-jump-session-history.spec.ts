import { expect, test, type Page } from '@playwright/test'

async function expectNoNewSearch(page: Page, count: string | null): Promise<void> {
  await page.evaluate(() =>
    document.dispatchEvent(new Event('fixture-history-await-search-settled'))
  )
  await expect(page.locator('html')).toHaveAttribute('data-fixture-history-search-settled', 'true')
  await expect(page.locator('html')).toHaveAttribute(
    'data-fixture-history-search-count',
    count ?? ''
  )
}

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
  await expect(input).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('textbox', { name: 'Fixture chat composer' })).toBeFocused()
  await expect(page.locator('html')).toHaveAttribute(
    'data-fixture-history-origin',
    'wt-cn:tab-chat-cn'
  )
  const resume = page.getByRole('button', { name: 'Open /resume' })
  await resume.click()
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('textbox', { name: 'Search sessions' })).toHaveValue('roadmap')
  await expect(dialog.getByText('Workspace roadmap review', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'More Session Actions' })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(resume).toBeFocused()
  await expect(page.locator('html')).toHaveAttribute(
    'data-fixture-history-origin',
    'wt-cn:tab-chat-cn'
  )
})

test('a browse query with no resolved workspace host waits for a host choice', async ({ page }) => {
  await page.goto(
    '/fixtures.html?id=worktree-jump/WorktreeJumpPalette:sessionHistoryUnresolvedHost&theme=dark',
    { waitUntil: 'domcontentloaded' }
  )
  await page.waitForFunction(
    () => document.documentElement.dataset.fixtureState === 'ready',
    undefined,
    { timeout: 30_000 }
  )
  await page.getByRole('option', { name: /Search Session History for/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Agent Session History' })
  await expect(dialog).toBeVisible()
  await expect(page.locator('[cmdk-input]')).toHaveCount(0)
  await expect(dialog.getByText('Choose a host to search Session History.')).toBeVisible()
  await expect(page.locator('html')).not.toHaveAttribute('data-fixture-history-search-scope', /.+/)
  await dialog.getByRole('button', { name: /Choose host/ }).click()
  await page.getByRole('menuitemradio', { name: /This computer|Local/ }).click()
  await expect(dialog.getByRole('textbox', { name: 'Search sessions' })).toHaveValue('roadmap')
  await expect(dialog.getByText('Archived roadmap review', { exact: true })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-fixture-history-search-scope', 'local')
  await expect(dialog.getByRole('textbox', { name: 'Search sessions' })).toBeFocused()
})

test('a vanished chosen host never revives discarded prefill on another host', async ({ page }) => {
  await page.goto(
    '/fixtures.html?id=worktree-jump/WorktreeJumpPalette:sessionHistoryUnresolvedHost&theme=dark',
    { waitUntil: 'domcontentloaded' }
  )
  await page.waitForFunction(
    () => document.documentElement.dataset.fixtureState === 'ready',
    undefined,
    { timeout: 30_000 }
  )
  await page.getByRole('option', { name: /Search Session History for/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Agent Session History' })
  await dialog.getByRole('button', { name: /Choose host/ }).click()
  await page.getByRole('menuitemradio', { name: 'Fixture paired host' }).click()
  const input = dialog.getByRole('textbox', { name: 'Search sessions' })
  await expect(input).toHaveValue('roadmap')
  await expect(page.locator('html')).toHaveAttribute(
    'data-fixture-history-search-scope',
    'runtime:fixture-runtime'
  )
  await input.fill('billing')
  await expect(page.locator('html')).toHaveAttribute('data-fixture-history-search-query', 'billing')
  await input.fill('')
  const count = await page.locator('html').getAttribute('data-fixture-history-search-count')
  await page.evaluate(() => document.dispatchEvent(new Event('fixture-history-remove-runtime')))
  await expect(input).toHaveCount(0)
  await expectNoNewSearch(page, count)
  await dialog.getByRole('button', { name: /Choose host/ }).click()
  await page.getByRole('menuitemradio', { name: /This computer|Local/ }).click()
  await expect(input).toHaveValue('')
  await expectNoNewSearch(page, count)
  await input.fill('new query')
  await expect(page.locator('html')).toHaveAttribute(
    'data-fixture-history-search-query',
    'new query'
  )
  await expect(page.locator('html')).toHaveAttribute('data-fixture-history-search-scope', 'local')
})

test('browser browse offers only its paired runtime as an actionable host', async ({ page }) => {
  await page.goto(
    '/fixtures.html?id=worktree-jump/WorktreeJumpPalette:sessionHistoryPairedBrowser&theme=dark',
    { waitUntil: 'domcontentloaded' }
  )
  await page.waitForFunction(
    () => document.documentElement.dataset.fixtureState === 'ready',
    undefined,
    { timeout: 30_000 }
  )
  await page.getByRole('option', { name: /Search Session History for/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Agent Session History' })
  await expect(page.locator('html')).not.toHaveAttribute('data-fixture-history-search-scope', /.+/)
  await dialog.getByRole('button', { name: /Choose host/ }).click()
  await expect(page.getByRole('menuitemradio')).toHaveCount(1)
  await page.getByRole('menuitemradio', { name: 'Fixture paired host' }).click()
  await expect(dialog.getByRole('textbox', { name: 'Search sessions' })).toHaveValue('roadmap')
  await expect(page.locator('html')).toHaveAttribute(
    'data-fixture-history-search-scope',
    'runtime:fixture-runtime'
  )
})

test('warm fixture rendering restores the desktop browser state', async ({ page }) => {
  await page.goto(
    '/fixtures.html?id=worktree-jump/WorktreeJumpPalette:sessionHistoryPairedBrowser&theme=dark',
    { waitUntil: 'domcontentloaded' }
  )
  await page.waitForFunction(() => document.documentElement.dataset.fixtureState === 'ready')
  await page.evaluate(async () => {
    const host: { render: (id: string, theme: string) => Promise<void> } = Reflect.get(
      window,
      '__orcaComponentFixtureHost'
    )
    await host.render('worktree-jump/WorktreeJumpPalette:sessionHistoryUnresolvedHost', 'dark')
  })
  await page.waitForFunction(() => document.documentElement.dataset.fixtureState === 'ready')
  await page.getByRole('option', { name: /Search Session History for/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Agent Session History' })
  await dialog.getByRole('button', { name: /Choose host/ }).click()
  await expect(page.getByRole('menuitemradio', { name: /This computer|Local/ })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-fixture-history-loaded-pair', '')
})

test('warm fixture teardown restores the prior synthetic runtime dispatcher', async ({ page }) => {
  await page.goto('/fixtures.html?id=worktree-jump/WorktreeJumpPalette:noMatches&theme=dark', {
    waitUntil: 'domcontentloaded'
  })
  await page.waitForFunction(() => document.documentElement.dataset.fixtureState === 'ready')
  const restored = await page.evaluate(async () => {
    const host: { render: (id: string, theme: string) => Promise<void> } = Reflect.get(
      window,
      '__orcaComponentFixtureHost'
    )
    const before = window.api.runtime.call
    await host.render('worktree-jump/WorktreeJumpPalette:sessionHistoryPairedBrowser', 'dark')
    const replaced = window.api.runtime.call !== before
    await host.render('worktree-jump/WorktreeJumpPalette:noMatches', 'dark')
    return { replaced, restored: window.api.runtime.call === before }
  })
  expect(restored).toEqual({ replaced: true, restored: true })
})

test('browser pairing revision changes require a fresh explicit search', async ({ page }) => {
  await page.goto(
    '/fixtures.html?id=worktree-jump/WorktreeJumpPalette:sessionHistoryPairedBrowser&theme=dark',
    { waitUntil: 'domcontentloaded' }
  )
  await page.waitForFunction(() => document.documentElement.dataset.fixtureState === 'ready')
  await page.getByRole('option', { name: /Search Session History for/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Agent Session History' })
  await dialog.getByRole('button', { name: /Choose host/ }).click()
  await page.getByRole('menuitemradio', { name: 'Fixture paired host' }).click()
  const input = dialog.getByRole('textbox', { name: 'Search sessions' })
  await expect(input).toHaveValue('roadmap')
  await expect(page.locator('html')).toHaveAttribute('data-fixture-history-search-query', 'roadmap')
  const calls = await page.locator('html').getAttribute('data-fixture-history-search-count')
  await page.evaluate(() => document.dispatchEvent(new Event('fixture-history-replace-pair')))
  await expect(input).toHaveCount(0)
  await expect(dialog.getByText('Choose another host and enter a new search.')).toBeVisible()
  await expectNoNewSearch(page, calls)
  await dialog.getByRole('button', { name: /Choose host/ }).click()
  await expect(page.getByRole('menuitemradio')).toHaveCount(1)
  await page.getByRole('menuitemradio', { name: 'Fixture paired host' }).click()
  await expect(input).toHaveValue('')
  await expectNoNewSearch(page, calls)
  await input.fill('new query')
  await expect(page.locator('html')).toHaveAttribute(
    'data-fixture-history-search-query',
    'new query'
  )
  await expect(page.locator('html')).toHaveAttribute(
    'data-fixture-history-search-scope',
    'runtime:fixture-runtime'
  )
  const newCalls = await page.locator('html').getAttribute('data-fixture-history-search-count')
  await page.evaluate(() => document.dispatchEvent(new Event('fixture-history-remove-pair')))
  await expect(input).toHaveCount(0)
  await dialog.getByRole('button', { name: /Choose host/ }).click()
  await expect(page.getByRole('menuitemradio')).toHaveCount(0)
  await expectNoNewSearch(page, newCalls)
})

test('a stale terminal resume does not navigate over a replacement history opening', async ({
  page
}) => {
  await page.goto(
    '/fixtures.html?id=worktree-jump/WorktreeJumpPalette:sessionHistorySearch&theme=dark',
    {
      waitUntil: 'domcontentloaded'
    }
  )
  await page.waitForFunction(() => document.documentElement.dataset.fixtureState === 'ready')
  await page.getByRole('option', { name: /Search Session History for/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Agent Session History' })
  await dialog.getByText('Archived roadmap review', { exact: true }).hover()
  const resume = dialog.getByTestId('ai-vault-session-resume')
  await expect(resume).toBeEnabled()
  await resume.click()
  await expect(page.locator('html')).toHaveAttribute('data-fixture-history-resume-started', 'true')
  await page.evaluate(() => document.dispatchEvent(new Event('fixture-history-replace-opening')))
  await expect(dialog.getByRole('textbox', { name: 'Search sessions' })).toHaveValue(
    'second request'
  )
  await page.evaluate(() => document.dispatchEvent(new Event('fixture-history-release-resume')))
  await expect(page.locator('html')).toHaveAttribute('data-fixture-history-resume-settled', 'true')
  await expect(dialog.getByRole('textbox', { name: 'Search sessions' })).toHaveValue(
    'second request'
  )
  await expect(page.locator('html')).toHaveAttribute(
    'data-fixture-history-origin',
    'wt-cn:tab-chat-cn'
  )
  await expect(page.locator('html')).toHaveAttribute('data-fixture-history-resume-tab-count', '8')
})

test('replacement request resets history inside the same modal slot', async ({ page }) => {
  await page.goto(
    '/fixtures.html?id=worktree-jump/WorktreeJumpPalette:sessionHistorySearch&theme=dark',
    { waitUntil: 'domcontentloaded' }
  )
  await page.waitForFunction(() => document.documentElement.dataset.fixtureState === 'ready')
  await page.getByRole('option', { name: /Search Session History for/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Agent Session History' })
  const input = dialog.getByRole('textbox', { name: 'Search sessions' })
  await expect(input).toHaveValue('roadmap')
  await input.fill('first edited query')
  await page.evaluate(() => document.dispatchEvent(new Event('fixture-history-replace-opening')))
  await expect(input).toHaveValue('second request')
  await expect(input).toBeFocused()
})
