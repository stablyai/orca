import type { Page } from '@stablyai/playwright-test'
import { expect } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import { waitForActiveWorktree, waitForSessionReady } from '../desktop/renderer-probes/store'

// Why fixture mode: sample data only; no DB, hub, terminal host, transcript or Keychain read.
test.use({ orcaAppExtraEnv: { QUIBO_FIXTURE_MODE: '1' } })

async function openFactoryPanel(page: Page, title: string): Promise<void> {
  const name = new RegExp(`^Quibo Factory: ${title}\\b`)
  const tab = page.getByRole('button', { name })
  const more = page.getByRole('button', { name: /^More sidebar tabs/ })
  // Plugin tabs arrive asynchronously and may land in the overflow menu.
  await expect(tab.or(more).first()).toBeVisible({ timeout: 30_000 })
  if (await tab.isVisible()) {
    await tab.click()
  } else {
    await more.click()
    await page.getByRole('menuitem', { name }).click()
  }
}

test('sample factory flow: Kanban, Architect, Inbox reply @golden', async ({ orcaPage }) => {
  await waitForSessionReady(orcaPage)
  await waitForActiveWorktree(orcaPage)
  await orcaPage.evaluate(() => window.__store?.getState().setRightSidebarOpen(true))

  await openFactoryPanel(orcaPage, 'Kanban')
  await expect(orcaPage.getByText('Add dark mode to the settings page')).toBeVisible()

  await openFactoryPanel(orcaPage, 'Workers')
  await expect(orcaPage.getByText('Architect', { exact: true })).toBeVisible()
  await orcaPage.getByRole('button', { name: 'Go to pane' }).click()
  // The sample host has no pane to focus, so reaching it is the refusal.
  await expect(
    orcaPage.getByText('Fixture mode: there is no real pane behind this agent')
  ).toBeVisible()

  await openFactoryPanel(orcaPage, 'Inbox')
  await expect(orcaPage.getByText('How long should old uploads be kept?').first()).toBeVisible()
  // The first card is the architect's escalation; only its button opens the thread.
  await orcaPage.getByRole('button', { name: 'Open thread' }).first().click()
  const reply = orcaPage.getByRole('textbox', { name: "Reply to architect's message" })
  await reply.fill('Keep them for 30 days.')
  await orcaPage.getByRole('button', { name: 'Send reply' }).click()
  // Sample messages are never sent; the draft must survive the refusal.
  await expect(orcaPage.getByText('This is a sample message. Refresh the Inbox.')).toBeVisible()
  await expect(reply).toHaveValue('Keep them for 30 days.')
})
