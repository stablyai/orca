import { expect, test } from '@stablyai/playwright-test'
import { createRestartSession } from '../desktop/electron-fixtures/orca-restart'

test('Layout B: control room, launch from Tasks, resume and approve in Needs you @golden', async () => {
  const testInfo = test.info()
  // Dynamic: Playwright compiles static imports to CommonJS, where import.meta fails.
  const { startSmokeEngine, writeSmokeProfile } =
    await import('../../../config/scripts/quibo-cdp-smoke-engine.mjs')
  const engine = await startSmokeEngine(0)
  // The restart session is the fixture that exposes its profile before the app reads it.
  const session = createRestartSession(testInfo, { ORCA_BACKGROUND_LAUNCH: '1' })
  let app: Awaited<ReturnType<typeof session.launch>>['app'] | undefined
  try {
    const address = engine.address()
    if (!address || typeof address === 'string') {
      throw new Error('The smoke engine has no TCP port')
    }
    writeSmokeProfile(session.userDataDir, address.port)
    const launched = await session.launch()
    app = launched.app
    const { page } = launched
    await page.setViewportSize({ width: 1400, height: 900 })

    const content = page.locator('[data-workspace-shell-content]')
    const tasks = page.getByTestId('quibo-tasks-view')
    const needsYou = page.getByTestId('quibo-needs-you-view')
    const taskGroup = (status: string) => tasks.getByRole('region', { name: status, exact: true })

    await test.step('Control room loads the seeded organisation', async () => {
      const rail = page.locator('[data-quibo-org-rail]')
      await expect(rail).toBeVisible({ timeout: 30_000 })
      await expect(rail).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 })
      await expect(
        rail.getByRole('button', { name: 'Organisation: Acme Robotics' })
      ).toHaveAttribute('aria-current', 'true')
      await expect(content).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 })
    })

    await test.step('Tasks shows the ticket waiting for its owner', async () => {
      await page.getByTestId('quibo-nav-tasks').click()
      await expect(taskGroup('Needs owner')).toContainText('T-104 · Rotate staging API keys')
      await expect(taskGroup('In progress')).not.toContainText('T-104')
    })

    await test.step('Launch in Tasks starts an open ticket', async () => {
      await tasks.getByText('Document the release checklist').click()
      await tasks.getByRole('button', { name: 'Launch', exact: true }).click()
      await expect(tasks.getByText('Launched ticket.')).toBeVisible()
      await expect(taskGroup('In progress')).toContainText('T-105 · Document the release checklist')
    })

    await test.step('Resume launches the ticket and it leaves Needs you', async () => {
      const bell = page.getByTestId('quibo-bell')
      await expect(bell).toHaveText('2')
      await bell.click()
      await page
        .getByTestId('quibo-bell-popover')
        .getByRole('button', { name: 'Rotate staging API keys' })
        .click()
      await expect(needsYou.locator('[aria-current]')).toContainText('Rotate staging API keys')
      await needsYou.getByRole('button', { name: 'Resume', exact: true }).click()
      await expect(needsYou.getByText('Launched ticket.')).toBeVisible()
      await expect(needsYou.getByText('Rotate staging API keys')).toBeHidden()
    })

    await test.step('Tasks shows the resumed ticket in progress', async () => {
      await page.getByTestId('quibo-nav-tasks').click()
      await expect(taskGroup('In progress')).toContainText('T-104 · Rotate staging API keys')
    })

    await test.step('Approving the pending approval empties Needs you', async () => {
      await page.getByTestId('quibo-bell').click()
      await page.getByTestId('quibo-bell-see-all').click()
      await expect(needsYou.getByText('Merge PR #42 into main')).toBeVisible()
      await needsYou.getByRole('button', { name: 'Approve', exact: true }).click()
      await expect(needsYou.getByText('Approved.', { exact: true })).toBeVisible()
      await expect(needsYou.getByText('Merge PR #42 into main')).toBeHidden()
      await expect(needsYou.getByText('Nothing needs you right now')).toBeVisible()
    })

    await test.step('Settings opens over the screen and closes back to it', async () => {
      const settings = page.getByTestId('quibo-settings-window')
      const orgMenu = page.getByTestId('quibo-org-menu')
      await orgMenu.click()
      await page.getByRole('menuitem', { name: 'Org settings' }).click()
      await expect(settings.getByTestId('quibo-org-page')).toContainText('Engine online')
      await settings.getByRole('radio', { name: 'App settings' }).click()
      await expect(settings.getByTestId('settings-page-general')).toHaveAttribute(
        'aria-current',
        'page'
      )
      await expect(needsYou).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(settings).toBeHidden()
      await expect(needsYou.getByText('Nothing needs you right now')).toBeVisible()
      await expect(orgMenu).toBeFocused()
    })
  } finally {
    await session.dispose(app)
    engine.closeAllConnections()
    await new Promise((resolve) => engine.close(resolve))
  }
})
