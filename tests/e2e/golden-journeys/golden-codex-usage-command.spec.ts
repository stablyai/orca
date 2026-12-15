import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect } from '@stablyai/playwright-test'
import { test } from '../fixtures/codex-usage-command-fixture'

test.use({ seedTestRepo: false })

test('Codex usage follows the configured command and reads live edits @golden', async ({
  electronApp,
  orcaPage,
  codexUsage
}, testInfo) => {
  await electronApp.evaluate(({ app, session }, backendUrl) => {
    const blockUsage = (target: Electron.Session) => {
      target.webRequest.onBeforeRequest({ urls: ['https://chatgpt.com/*'] }, (details, callback) =>
        callback({ redirectURL: backendUrl + new URL(details.url).pathname })
      )
    }
    blockUsage(session.defaultSession)
    app.on('session-created', blockUsage)
  }, codexUsage.backendUrl)
  const isolatedHome = await electronApp.evaluate(({ app }) => app.getPath('home'))
  const codexHome = path.join(isolatedHome, '.codex')
  mkdirSync(codexHome, { recursive: true })
  const payload = Buffer.from(
    JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })
  ).toString('base64url')
  writeFileSync(
    path.join(codexHome, 'auth.json'),
    JSON.stringify({
      tokens: { access_token: `e30.${payload}.sig`, account_id: 'fixture-account' }
    })
  )
  await orcaPage.setViewportSize({ width: 1440, height: 900 })
  await orcaPage.waitForFunction(() => Boolean(window.__store?.getState().settings))
  const command = codexUsage.command
  await orcaPage.evaluate(async (codex) => {
    await window.__store!.getState().updateSettingsOrThrow({
      uiLanguage: 'zh',
      agentCmdOverrides: { codex },
      httpProxyUrl: 'http://127.0.0.1:9',
      httpProxyBypassRules: '127.0.0.1'
    })
  }, command)
  const configured = await orcaPage.evaluate(
    async () =>
      (await window.api.rateLimits.refreshCodexForTarget({ runtime: 'host', wslDistro: null }))
        .codex
  )
  await testInfo.attach('configured-reading', {
    body: JSON.stringify(configured, null, 2),
    contentType: 'application/json'
  })
  expect(configured?.status).toBe('ok')
  const usage = orcaPage.locator('[data-usage-trigger]')
  await expect(usage).toBeVisible()
  await usage.click()
  const menu = orcaPage.getByRole('menu')
  await expect(menu).toContainText('Codex')
  await menu.screenshot({
    path: testInfo.outputPath('configured-usage.png'),
    animations: 'disabled'
  })
  expect(configured?.session?.usedPercent).toBe(37)
  await orcaPage.keyboard.press('Escape')

  await orcaPage.evaluate(async () => {
    await window.api.settings.set({ agentCmdOverrides: {} })
  })
  const stock = await orcaPage.evaluate(
    async () =>
      (await window.api.rateLimits.refreshCodexForTarget({ runtime: 'host', wslDistro: null }))
        .codex
  )
  expect(stock?.status).toBe('ok')
  expect(stock?.session?.usedPercent).toBe(7)

  await orcaPage.evaluate(
    async (codex) => {
      await window.api.settings.set({ agentCmdOverrides: { codex } })
    },
    JSON.stringify(path.join(codexUsage.root, 'missing-codex'))
  )
  const invalid = await orcaPage.evaluate(
    async () =>
      (await window.api.rateLimits.refreshCodexForTarget({ runtime: 'host', wslDistro: null }))
        .codex
  )
  await testInfo.attach('invalid-reading', {
    body: JSON.stringify(invalid, null, 2),
    contentType: 'application/json'
  })
  expect(invalid?.status).toBe('error')
  // The service retains a last good reading while exposing the new failure.
  expect(invalid?.error).toContain('Command setting is not a runnable program')

  codexUsage.enableBackend()
  const fallback = await orcaPage.evaluate(
    async () =>
      (await window.api.rateLimits.refreshCodexForTarget({ runtime: 'host', wslDistro: null }))
        .codex
  )
  await testInfo.attach('fallback-reading', {
    body: JSON.stringify(fallback),
    contentType: 'application/json'
  })
  expect(fallback?.status).toBe('ok')
  expect(fallback?.session?.usedPercent).toBe(61)
  expect(fallback?.usageMetadata?.source).toBe('web')
  expect(fallback?.usageMetadata?.commandWarning).toContain(
    'Command setting is not a runnable program'
  )
  await usage.click()
  await expect(menu).toContainText('61%')
  await expect(menu.getByRole('status')).toContainText('网络备用查询')
  await menu.screenshot({
    path: testInfo.outputPath('fallback-warning.png'),
    animations: 'disabled'
  })
  await menu.getByRole('menuitem').filter({ hasText: 'Codex' }).first().hover()
  const details = orcaPage.getByRole('menu').last()
  await expect(orcaPage.getByRole('menu')).toHaveCount(2)
  await expect(details.getByRole('status')).toContainText('网络备用查询')
  await expect(details).toContainText('61%')
  await details.screenshot({
    path: testInfo.outputPath('fallback-details.png'),
    animations: 'disabled'
  })
  await orcaPage.keyboard.press('Escape')
  await orcaPage.keyboard.press('Escape')
  await orcaPage.evaluate(async (codex) => {
    await window.api.settings.set({ agentCmdOverrides: { codex } })
  }, command)
  const recovered = await orcaPage.evaluate(
    async () =>
      (await window.api.rateLimits.refreshCodexForTarget({ runtime: 'host', wslDistro: null }))
        .codex
  )
  expect(recovered?.session?.usedPercent).toBe(37)
  expect(recovered?.usageMetadata?.commandWarning).toBeUndefined()
  await usage.click()
  await expect(menu).toContainText('37%')
  await expect(menu.getByRole('status')).toHaveCount(0)
})
