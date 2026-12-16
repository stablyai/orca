import type { Page } from '@stablyai/playwright-test'
import { expect } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import { waitForActiveWorktree, waitForSessionReady } from '../desktop/renderer-probes/store'
import { dismissSetupScriptPrompts } from '../workspaces/sidebar/sidebar-setup-prompt'
import { findPageByWindowKey } from './multi-window/multi-window-golden-assertions'
import { claimNewWindow } from './multi-window/multi-window-golden-steps'

// Profiles may inherit the legacy search chord (Mod+J), so press whatever the store resolved.
async function pressAction(
  page: Page,
  actionId: 'app.settings' | 'worktree.palette' | 'worktree.quickOpen',
  fallback: string
): Promise<void> {
  const binding = await page.evaluate(
    ([id, fallbackBinding]) => window.__store?.getState().keybindings?.[id]?.[0] ?? fallbackBinding,
    [actionId, fallback] as const
  )
  const parts = binding.split('+')
  const key = parts.pop()!
  const modifiers = parts.map((part) => (part === 'Mod' ? 'ControlOrMeta' : part))
  const playwrightKey = key === 'Comma' ? ',' : key.length === 1 ? key.toLowerCase() : key
  await page.keyboard.press([...modifiers, playwrightKey].join('+'))
}

test('secondary window opens Search everything and Go to File, and routes Settings to main @golden', async ({
  electronApp,
  orcaPage
}, testInfo) => {
  await waitForSessionReady(orcaPage)
  await dismissSetupScriptPrompts(orcaPage)
  const workspaceKey = await waitForActiveWorktree(orcaPage)
  const windowKey = await claimNewWindow(orcaPage, {
    kind: 'workspace',
    hostId: 'local',
    workspaceKey
  })
  const page = await findPageByWindowKey(electronApp, windowKey)
  await page.setViewportSize({ width: 1280, height: 800 })
  await waitForSessionReady(page)
  await dismissSetupScriptPrompts(page)

  const terminalInput = page.locator('.xterm-helper-textarea').first()
  await terminalInput.focus()
  await pressAction(page, 'worktree.palette', 'Mod+K')
  const palette = page.getByRole('dialog', { name: 'Jump to...', exact: true })
  await expect(palette).toBeVisible()
  await expect(orcaPage.getByRole('dialog', { name: 'Jump to...', exact: true })).toBeHidden()
  await testInfo.attach('secondary-window-search', {
    body: await page.screenshot(),
    contentType: 'image/png'
  })
  await pressAction(page, 'worktree.palette', 'Mod+K')
  await expect(palette).toBeHidden()

  await terminalInput.focus()
  await pressAction(page, 'worktree.quickOpen', 'Mod+P')
  const quickOpen = page.getByRole('dialog', { name: 'Go to file', exact: true })
  await expect(quickOpen).toBeVisible()
  await expect(orcaPage.getByRole('dialog', { name: 'Go to file', exact: true })).toBeHidden()
  await pressAction(page, 'worktree.quickOpen', 'Mod+P')
  await expect(quickOpen).toBeHidden()

  if (process.platform === 'darwin') {
    await terminalInput.focus()
    await pressAction(page, 'app.settings', 'Mod+Comma')
    await expect(orcaPage.locator('.settings-view-shell')).toBeVisible()
    await expect(page.locator('.settings-view-shell')).toBeHidden()
  }
})
