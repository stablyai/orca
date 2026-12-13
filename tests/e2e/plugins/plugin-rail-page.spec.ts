/**
 * Invariants of a plugin page on the app rail, where a silent regression costs data or crosses the approval
 * boundary:
 * - unsaved Settings are not dropped by the rail entry or by `orca plugin open` unless the person approves, and a
 *   question that `orca plugin open` asked ends with that command;
 * - the page's plugin content is mounted only while the plugin is approved and enabled: it goes when plugins are
 *   switched off, and a restart restores the page only while the approved plugin list still offers it.
 */
import { execFile } from 'node:child_process'
import path from 'node:path'
import {
  expect,
  type ElectronApplication,
  type Locator,
  type Page
} from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import { createRestartSession } from '../desktop/electron-fixtures/orca-restart'

const PLUGIN_ROOT = path.join(process.cwd(), 'examples', 'plugins', 'left-navigation')
// The example names its own publisher, so its key does not depend on the folder it loads from.
const PLUGIN_KEY = 'your-github-user.left-navigation'
const TAB_KEY = `plugin:${PLUGIN_KEY}/reviews`
// The rail names a plugin page with its plugin, like a right-sidebar tab.
const ENTRY_NAME = 'Left Navigation Example: MRs'
const UNAVAILABLE = 'This plugin panel is no longer available.'

/** Turns the rail and the plugin system on, loads the example as a dev plugin and approves it. */
async function enableRailAndExamplePlugin(page: Page): Promise<void> {
  await page.evaluate(
    async (devPluginPaths) => {
      const settings = await window.api.settings.set({
        pluginSystemEnabled: true,
        experimentalAppRail: true,
        devPluginPaths
      })
      window.__store?.setState({ settings })
      for (const plugin of await window.api.plugins.refresh()) {
        if (plugin.isDev && plugin.status === 'pending' && plugin.consentFingerprint) {
          await window.api.plugins.consent({
            pluginKey: plugin.pluginKey,
            reviewedFingerprint: plugin.consentFingerprint,
            decision: 'approve'
          })
        }
      }
      await window.api.plugins.refresh()
    },
    [PLUGIN_ROOT]
  )
}

async function setPluginSystemEnabled(page: Page, enabled: boolean): Promise<void> {
  await page.evaluate(async (pluginSystemEnabled) => {
    const settings = await window.api.settings.set({ pluginSystemEnabled })
    window.__store?.setState({ settings })
  }, enabled)
}

/** `orca plugin open`, as a person runs it from a terminal, against this test's own profile. */
async function orcaPluginOpen(
  app: ElectronApplication
): Promise<{ ok: boolean; message?: string }> {
  const { userData, home } = await app.evaluate(({ app: electronApp }) => ({
    userData: electronApp.getPath('userData'),
    home: electronApp.getPath('home')
  }))
  const out = await new Promise<string>((resolve) => {
    execFile(
      process.execPath,
      [path.join(process.cwd(), 'out', 'cli', 'index.js'), 'plugin', 'open', PLUGIN_KEY, '--json'],
      {
        env: { PATH: process.env.PATH ?? '', HOME: home, ORCA_USER_DATA_PATH: userData },
        encoding: 'utf8',
        timeout: 60_000
      },
      // A refusal exits nonzero with its JSON answer on stdout.
      (_error, stdout) => resolve(stdout)
    )
  })
  const answer: { ok: boolean; error?: { message?: string } } = JSON.parse(out)
  return { ok: answer.ok, message: answer.error?.message }
}

const railEntry = (page: Page): Locator =>
  page
    .getByRole('navigation', { name: 'App navigation' })
    .getByRole('button', { name: ENTRY_NAME, exact: true })
/** The page's plugin content: an isolated guest inside the surface `orca plugin shot` captures. */
const pageGuest = (page: Page): Locator =>
  page.locator(`[data-plugin-panel-surface="${TAB_KEY}"] webview`)
const discardDialog = (page: Page): Locator =>
  page
    .locator('[role="dialog"], [role="alertdialog"]')
    .filter({ hasText: 'Discard unsaved AI settings?' })

/** Opens Settings on the Chat pane and types into a field that keeps an unsaved draft. */
async function openSettingsWithUnsavedDraft(page: Page): Promise<Locator> {
  await page.evaluate(() => {
    const state = window.__store!.getState()
    state.openSettingsTarget({ pane: 'chat', repoId: null })
    state.openSettingsPage()
  })
  const draft = page.locator('textarea[id$="-command-template"]')
  await expect(draft).toBeAttached({ timeout: 15_000 })
  // The chat naming command sits in a collapsed section; open it with the section's own button.
  await draft.evaluate((field) => {
    const section = field.closest('[hidden]')
    const toggles = section?.parentElement?.querySelectorAll<HTMLElement>(
      'button[aria-expanded="false"]'
    )
    Array.from(toggles ?? [])
      .find((toggle) => !section?.contains(toggle))
      ?.click()
  })
  await expect(draft).toBeVisible()
  await draft.fill('unsaved {basePrompt}')
  return draft
}

test('unsaved Settings survive the rail entry and `orca plugin open` until the person approves', async ({
  orcaPage,
  electronApp
}) => {
  await orcaPage.setViewportSize({ width: 1280, height: 800 })
  await enableRailAndExamplePlugin(orcaPage)
  const entry = railEntry(orcaPage)
  await expect(entry).toHaveCount(1, { timeout: 20_000 })
  const draft = await openSettingsWithUnsavedDraft(orcaPage)

  // The rail entry asks first; Cancel keeps Settings and the draft.
  await entry.click()
  await expect(discardDialog(orcaPage)).toBeVisible()
  await discardDialog(orcaPage).getByRole('button', { name: 'Cancel' }).click()
  await expect(discardDialog(orcaPage)).toHaveCount(0)
  await expect(draft).toHaveValue('unsaved {basePrompt}')
  await expect(entry).not.toHaveAttribute('aria-current', 'page')

  // `orca plugin open` waits on the same question; keeping Settings refuses the open.
  const refused = orcaPluginOpen(electronApp)
  await expect(discardDialog(orcaPage)).toBeVisible({ timeout: 20_000 })
  await discardDialog(orcaPage).getByRole('button', { name: 'Cancel' }).click()
  await expect(discardDialog(orcaPage)).toHaveCount(0)
  expect((await refused).ok).toBe(false)
  await expect(draft).toHaveValue('unsaved {basePrompt}')

  // A question nobody answers ends with the command, so a late Discard has nothing to act on.
  const unanswered = orcaPluginOpen(electronApp)
  await expect(discardDialog(orcaPage)).toBeVisible({ timeout: 20_000 })
  const expired = await unanswered
  expect(expired.ok).toBe(false)
  expect(expired.message).toContain('was not answered in time')
  await expect(discardDialog(orcaPage)).toHaveCount(0)
  await expect(draft).toHaveValue('unsaved {basePrompt}')
  await expect(entry).not.toHaveAttribute('aria-current', 'page')

  // Only an explicit Discard leaves Settings for the page.
  const opened = orcaPluginOpen(electronApp)
  await expect(discardDialog(orcaPage)).toBeVisible({ timeout: 20_000 })
  await discardDialog(orcaPage).getByRole('button', { name: 'Discard' }).click()
  expect((await opened).ok).toBe(true)
  await expect(entry).toHaveAttribute('aria-current', 'page')
})

test('plugin page content is mounted only while the plugin is approved and enabled, across a restart', async () => {
  // Three cold launches of one profile; the default budget covers about two.
  test.setTimeout(240_000)
  const session = createRestartSession(test.info())
  let app: ElectronApplication | undefined
  try {
    let launched = await session.launch()
    app = launched.app
    await enableRailAndExamplePlugin(launched.page)
    await railEntry(launched.page).click()
    await expect(pageGuest(launched.page)).toBeVisible({ timeout: 20_000 })

    // Switching plugins off takes the open page's content away at once; switching them on brings it back.
    await setPluginSystemEnabled(launched.page, false)
    await expect(pageGuest(launched.page)).toHaveCount(0)
    await expect(launched.page.getByText(UNAVAILABLE)).toBeVisible()
    await setPluginSystemEnabled(launched.page, true)
    await expect(pageGuest(launched.page)).toBeVisible({ timeout: 20_000 })
    await session.close(app)

    // The page comes back: its route names the panel, and the approved list still offers it.
    launched = await session.launch()
    app = launched.app
    await expect(railEntry(launched.page)).toHaveAttribute('aria-current', 'page', {
      timeout: 30_000
    })
    await expect(pageGuest(launched.page)).toBeVisible({ timeout: 20_000 })

    await launched.page.evaluate(
      (pluginKey) => window.api.plugins.setEnabled({ pluginKey, enabled: false }),
      PLUGIN_KEY
    )
    await expect(pageGuest(launched.page)).toHaveCount(0, { timeout: 20_000 })
    await session.close(app)

    // Disabled since: the restored route never mounts the plugin's content.
    launched = await session.launch()
    app = launched.app
    await expect(launched.page.getByText(UNAVAILABLE)).toBeVisible({ timeout: 30_000 })
    await expect(pageGuest(launched.page)).toHaveCount(0)
    await expect(railEntry(launched.page)).toHaveCount(0)
  } finally {
    await session.dispose(app)
  }
})
