import { expect, type Page } from '@stablyai/playwright-test'

const SLOW = { timeout: 30_000 }

/** Starts a Claude chat from the New tab menu. */
export async function startClaudeChatFromNewTabMenu(page: Page, claude: string): Promise<void> {
  await page.evaluate(async (command) => {
    await window.__store?.getState().updateSettings({
      nativeChatProviders: { claude: true, codex: true },
      defaultTuiAgent: 'claude',
      claudeCodeThemeSyncOffer: 'settled',
      agentCmdOverrides: { claude: command }
    })
  }, claude)
  // Not forced: the button moves when the tab gets its title, and a focus that the starting terminal still has
  // queued closes the menu. An unforced click first waits until the button held still for two frames.
  await page.getByRole('button', { name: 'New tab', exact: true }).last().click()
  const claudeItem = page.getByRole('menuitem', { name: /^Claude(?:\s|$)/i }).first()
  await expect(claudeItem).toBeVisible(SLOW)
  await claudeItem.click({ force: true })
}
