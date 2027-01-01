import { expect, test } from '@playwright/test'

const folderKey = 'orca.botSidebarFolders.v1'
const shortcut = '[data-bot-folder-shortcut="local/triage"]'
const row = '[data-bot-sidebar-entry="local/triage"]'

test.setTimeout(120_000)

test.beforeEach(async ({ page }) => {
  await page.addInitScript((key) => {
    localStorage.setItem('orca.botSidebarAppearance', 'tree')
    localStorage.setItem(
      key,
      JSON.stringify({
        folders: [
          {
            id: 'team',
            name: 'Team',
            icon: 'Layers',
            folded: true,
            keys: [...Array.from({ length: 18 }, (_, i) => `local/room-${i}`), 'local/triage']
          }
        ],
        loose: ['local/disk', 'folder:team', 'local/release']
      })
    )
  }, folderKey)
  await page.goto(
    '/fixtures.html?id=bots/sidebar/rows/BotCollapsedPreview:distantAvatar&theme=light'
  )
  await expect(page.locator(shortcut)).toBeVisible()
  await expect(page.locator('output')).toHaveText('folder:fw-disk')
})

for (const gesture of ['mouse', 'Enter']) {
  test(`Tree avatar reveals a distant row with ${gesture} and leaves the workspace selected`, async ({
    page
  }) => {
    const target = page.locator(row)
    await expect(target).toHaveCount(0)
    const avatar = page.locator(shortcut)
    await (gesture === 'mouse' ? avatar.click() : avatar.press('Enter'))
    await expect(target.locator(':focus')).toHaveCount(1)
    await expect(target).toBeInViewport()
    const list = page.locator('[data-bot-sidebar-list]')
    expect(await list.evaluate((element) => element.scrollTop > element.clientHeight)).toBe(true)
    await expect(page.locator('output')).toHaveText('folder:fw-disk')
  })
}

test('moving focus cancels the avatar reveal waiting for the folder lock', async ({ page }) => {
  await page.evaluate(async (key) => {
    const held = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    document.addEventListener('release-fold', () => release.resolve(), { once: true })
    void navigator.locks.request(key, () => {
      held.resolve()
      return release.promise
    })
    await held.promise
  }, folderKey)
  const avatar = page.locator(shortcut)
  await avatar.press('Enter')
  const other = page.getByRole('button', { name: 'Team', exact: true })
  await other.focus()
  await page.evaluate(async (key) => {
    document.dispatchEvent(new Event('release-fold'))
    await navigator.locks.request(key, () => {})
  }, folderKey)
  await expect(other).toBeFocused()
  await expect(avatar).toBeVisible()
  await expect(page.locator(row)).toHaveCount(0)
  await expect(page.locator('output')).toHaveText('folder:fw-disk')
})
