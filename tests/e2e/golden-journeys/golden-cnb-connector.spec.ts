import { expect } from '@stablyai/playwright-test'
import path from 'node:path'
import { test } from '../desktop/electron-fixtures/orca-app'

test.use({
  trace: 'off',
  orcaAppExtraArgs: process.platform === 'darwin' ? ['--use-mock-keychain'] : []
})
test('opens the CNB integration provider from Tasks and edits existing plugin settings @golden', async ({
  orcaPage: page
}, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(async (fixture) => {
    const host = window.api.plugins
    const installed = await host.install({ kind: 'local-path', path: fixture })
    if (!installed.ok) {
      throw new Error(installed.error)
    }
    await host.consent({
      pluginKey: installed.pluginKey,
      reviewedFingerprint: installed.consentFingerprint,
      decision: 'approve'
    })
    await host.setEnabled({ pluginKey: installed.pluginKey, enabled: true })
    await window.__store!.getState().updateSettings({
      uiLanguage: 'en',
      experimentalAppRail: true,
      showTasksButton: true,
      defaultTaskSource: 'github',
      botsEnabled: false
    })
    await host.cnbNativeTasks!({ mode: 'config' })
    await host.cnbNativeTasks!({ mode: 'configure', repo: '' })
  }, path.resolve('tests/e2e/fixtures/cnb-task-provider'))
  await page.locator('[data-app-rail-item="tasks"]').click()
  const browseCnb = page.getByRole('button', { name: 'Browse CNB tasks' })
  await expect(browseCnb).toHaveAttribute('aria-pressed', 'false')
  await browseCnb.click()
  await expect(browseCnb).toHaveAttribute('aria-pressed', 'true')
  const link = page.getByRole('button', { name: 'Configure CNB', exact: true })
  await expect(link).toHaveCount(1)
  await page.screenshot({ path: info.outputPath('empty-tasks.png') })
  await link.click()
  const repo = page.getByRole('textbox', { name: 'CNB repository', exact: true })
  await expect(repo).toHaveValue('')
  await repo.fill('fixture/updated')
  await page.getByRole('button', { name: 'Save repository' }).click()
  await expect(page.getByRole('button', { name: 'Save repository' })).toBeDisabled()
  const token = page
    .locator('input[type="password"]')
    .and(page.getByLabel('Access token', { exact: true }))
  const secure = await page.evaluate(
    async () => (await window.api.plugins.cnbNativeTasks!({ mode: 'config' })).protected
  )
  if (secure) {
    await expect(page.getByRole('button', { name: 'Remove token' })).toBeVisible()
    await expect(token).toHaveValue('')
    await page.getByRole('button', { name: 'Remove token' }).click()
    await expect(page.getByRole('button', { name: 'Remove token' })).toHaveCount(0)
    const fixtureToken = crypto.randomUUID()
    await token.fill(fixtureToken)
    await repo.fill('fixture/intermediate')
    await page.getByRole('button', { name: 'Save repository' }).click()
    await expect(page.getByRole('button', { name: 'Save repository' })).toBeDisabled()
    await expect(token).toHaveValue(fixtureToken)
    await repo.fill('fixture/updated')
    await page.getByRole('button', { name: 'Save token' }).click()
    await expect(page.getByRole('button', { name: 'Remove token' })).toBeVisible()
    await expect(token).toHaveValue('')
    await expect(repo).toHaveValue('fixture/updated')
    await page.getByRole('button', { name: 'Save repository' }).click()
    await expect(page.getByRole('button', { name: 'Save repository' })).toBeDisabled()
  } else {
    await expect(token).toBeDisabled()
  }
  await page.getByRole('button', { name: 'Back to app' }).click()
  await expect(
    page.getByRole('button', { name: 'Persist the workspace association' })
  ).toBeVisible()
  await expect(page.getByText('CNB · fixture/updated')).toBeVisible()
  await expect(page.getByRole('button', { name: 'CNB', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  if (secure) {
    await expect(link).toHaveCount(0)
  }
  await page.screenshot({ path: info.outputPath('connected-tasks.png') })
  const defaultPage = await page.evaluate(() =>
    window.api.plugins.cnbNativeTasks!({
      mode: 'read',
      kind: 'issues',
      section: 'list',
      repo: 'fixture/updated'
    })
  )
  expect(defaultPage.rows?.[0]?.title).toBe('CNB fixture issue')
  await page.evaluate(async () => {
    const state = window.__store!.getState()
    await state.updateSettings({ botsEnabled: true })
    const response = await window.api.runtime.call({
      method: 'bots.create',
      params: { name: 'Connector fixture' }
    })
    if (!response.ok) {
      throw new Error('Could not create fixture bot')
    }
    state.openSettingsTarget({ pane: 'bots', repoId: null })
    state.openSettingsPage()
  })
  await page
    .getByRole('button', { name: /^Connector fixture\b/ })
    .first()
    .click()
  await page
    .getByRole('button', { name: /Connectors/ })
    .last()
    .click()
  await expect(page.getByRole('button', { name: /CNB/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Integrations', exact: true }).click()
  const providers = page.locator('[data-settings-group]').filter({ hasText: 'Task providers' })
  await expect(providers.getByText('CNB', { exact: true })).toBeVisible()
  await expect(providers.getByText('Linear', { exact: true })).toBeVisible()
  const cnbProvider = providers.getByRole('button', { name: /^CNB\b/ })
  if ((await cnbProvider.getAttribute('aria-expanded')) === 'false') {
    await cnbProvider.click()
  }
  await expect(repo).toHaveValue('fixture/updated')
  if (secure) {
    await expect(page.getByRole('button', { name: 'Remove token' })).toBeVisible()
    await expect(token).toHaveValue('')
  }
  await providers.evaluate((group) => group.scrollIntoView({ block: 'start' }))
  await page.screenshot({ path: info.outputPath('integration-provider.png') })
  await page.getByRole('button', { name: 'Back to app' }).click()
  await page.getByRole('button', { name: 'Checks', exact: true }).last().click()
  await page.getByRole('tab', { name: 'Build history' }).click()
  await expect(page.getByRole('alert')).toContainText('403')
  await link.click()
  await expect(providers.getByText('CNB', { exact: true })).toBeInViewport()
  await expect(repo).toHaveValue('fixture/updated')
  await page.evaluate(async () => {
    await window.api.plugins.setEnabled({ pluginKey: 'local.cnb-tasks', enabled: false })
  })
  await expect(providers.getByText('Plugin not active')).toBeVisible()
  await expect(repo).toHaveCount(0)
  await providers.getByRole('button', { name: 'Open Plugins' }).click()
  await expect(page.getByRole('region', { name: 'Plugins', exact: true })).toBeVisible()
})
