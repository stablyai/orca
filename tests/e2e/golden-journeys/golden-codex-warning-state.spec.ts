import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  expect,
  type ElectronApplication,
  type Page,
  type TestInfo
} from '@stablyai/playwright-test'
import type { ProviderRateLimits } from '../../../src/shared/agent-usage/rate-limits/rate-limit-types'
import { test, type UsageFixture } from '../fixtures/codex-usage-command-fixture'

test.use({ seedTestRepo: false })
type Scope = { electronApp: ElectronApplication; orcaPage: Page; codexUsage: UsageFixture }
const unavailable = 'Codex 命令不可用'
const fallback = /web fallback|网络备用查询/

async function refresh(page: Page): Promise<ProviderRateLimits> {
  const reading = await page.evaluate(
    async () =>
      (await window.api.rateLimits.refreshCodexForTarget({ runtime: 'host', wslDistro: null }))
        .codex
  )
  expect(reading).not.toBeNull()
  return reading!
}

async function configure(page: Page, codex: string): Promise<void> {
  await page.evaluate(async (command) => {
    await window.api.settings.set({ agentCmdOverrides: { codex: command } })
  }, codex)
}

async function warningReady({ electronApp, orcaPage: page, codexUsage }: Scope, seedUsage = true) {
  await electronApp.evaluate(({ app, session }, url) => {
    const redirect = (target: Electron.Session) => {
      target.webRequest.onBeforeRequest({ urls: ['https://chatgpt.com/*'] }, (details, done) =>
        done({ redirectURL: url + new URL(details.url).pathname })
      )
    }
    redirect(session.defaultSession)
    app.on('session-created', redirect)
  }, codexUsage.backendUrl)
  const home = await electronApp.evaluate(({ app }) => app.getPath('home'))
  const codexHome = path.join(home, '.codex')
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
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForFunction(() => Boolean(window.__store?.getState().settings))
  await page.evaluate(async () => {
    await window.__store!.getState().updateSettingsOrThrow({ uiLanguage: 'zh' })
  })
  await page.evaluate(
    async (command) => {
      await window.api.settings.set({
        uiLanguage: 'zh',
        agentCmdOverrides: { codex: command },
        httpProxyUrl: 'http://127.0.0.1:9',
        httpProxyBypassRules: '127.0.0.1'
      })
    },
    JSON.stringify(path.join(codexUsage.root, 'missing-codex'))
  )
  if (seedUsage) {
    codexUsage.enableBackend()
  }
  const first = await refresh(page)
  expect(first.status).toBe(seedUsage ? 'ok' : 'error')
  expect(first.session?.usedPercent ?? null).toBe(seedUsage ? 61 : null)
  expect(first.usageMetadata?.commandWarning).toContain('not a runnable program')
  return first
}

async function observe(page: Page, info: TestInfo, reading: ProviderRateLimits) {
  await page.locator('[data-usage-trigger]').click()
  const menu = page.getByRole('menu').first()
  await expect(menu).toContainText('Codex')
  const label = await menu.innerText()
  await menu.screenshot({ path: info.outputPath('menu.png'), animations: 'disabled' })
  await menu.getByRole('menuitem').filter({ hasText: 'Codex' }).first().hover()
  await expect(page.getByRole('menu')).toHaveCount(2)
  const details = page.getByRole('menu').last()
  await details.screenshot({ path: info.outputPath('details.png'), animations: 'disabled' })
  await info.attach('observed', {
    body: JSON.stringify({ reading, label, details: await details.innerText() }),
    contentType: 'application/json'
  })
  return { menu, details }
}

test('N05 repaired command with a new query failure drops the old diagnostic @golden', async ({
  electronApp,
  orcaPage,
  codexUsage
}, info) => {
  const scope = { electronApp, orcaPage, codexUsage }
  const first = await warningReady(scope)
  scope.codexUsage.failWeb(503)
  scope.codexUsage.failRpc()
  await configure(scope.orcaPage, scope.codexUsage.command)
  const current = await refresh(scope.orcaPage)
  const { menu, details } = await observe(scope.orcaPage, info, current)
  await expect(menu.getByRole('status')).toHaveCount(0)
  await expect(details.getByRole('status')).toHaveCount(0)
  await expect(details).toContainText('temporary RPC outage from repaired command')
  expect(current.status).toBe('error')
  expect(current.session?.usedPercent).toBe(61)
  expect(current.updatedAt).toBe(first.updatedAt)
  expect(current.usageMetadata?.commandWarning).toBeUndefined()
})

test('N08 failing fallback keeps only the current command diagnosis @golden', async ({
  electronApp,
  orcaPage,
  codexUsage
}, info) => {
  const scope = { electronApp, orcaPage, codexUsage }
  const first = await warningReady(scope)
  scope.codexUsage.failWeb(503)
  const current = await refresh(scope.orcaPage)
  const { menu, details } = await observe(scope.orcaPage, info, current)
  await expect(menu).not.toContainText(fallback)
  await expect(details).not.toContainText(fallback)
  await expect(details).not.toContainText('not a runnable program')
  await expect(menu).toContainText(unavailable)
  expect((await details.innerText()).split(unavailable).length - 1).toBe(1)
  expect(current.status).toBe('error')
  expect(current.session?.usedPercent).toBe(61)
  expect(current.updatedAt).toBe(first.updatedAt)
})

for (const scenario of [
  { name: 'X03 cached usage with HTTP 503', status: 503, cached: true },
  { name: 'X04 no cached usage with HTTP 503', status: 503, cached: false },
  { name: 'X05 cached usage with HTTP 429', status: 429, cached: true }
]) {
  test(`${scenario.name} shows the command warning once @golden`, async ({
    electronApp,
    orcaPage,
    codexUsage
  }, info) => {
    const scope = { electronApp, orcaPage, codexUsage }
    const initial = await warningReady(scope, scenario.cached)
    codexUsage.failWeb(scenario.status)
    const current = await refresh(orcaPage)
    const { details } = await observe(orcaPage, info, current)
    expect((await details.innerText()).split(unavailable).length - 1).toBe(1)
    await expect(details).toContainText('刷新失败')
    if (scenario.cached) {
      expect(current.session?.usedPercent).toBe(initial.session?.usedPercent)
      await expect(details).toContainText('61%')
    } else {
      expect(current.session).toBeNull()
      await expect(details).not.toContainText('61%')
    }
    expect(current.status).toBe('error')
    if (scenario.status === 429) {
      expect(current.usageMetadata?.failureKind).toBe('rate-limited')
    }
  })
}

test('N06 revoked login and invalid command remain visible together @golden', async ({
  electronApp,
  orcaPage,
  codexUsage
}, info) => {
  const scope = { electronApp, orcaPage, codexUsage }
  await warningReady(scope)
  scope.codexUsage.failWeb(401)
  const current = await refresh(scope.orcaPage)
  const { menu, details } = await observe(scope.orcaPage, info, current)
  await expect(menu.getByRole('status')).toBeVisible()
  await expect(details.getByRole('status')).toBeVisible()
  await expect(menu.getByRole('status')).toContainText(unavailable)
  await expect(details.getByRole('status')).toContainText(unavailable)
  await expect(menu).toContainText('已退出登录')
  await expect(details).toContainText('已退出登录')
  await expect(details.getByRole('menuitem', { name: '添加其他账户…' })).toBeEnabled()
  await expect(details).not.toContainText(fallback)
  expect(current.usageMetadata?.failureKind).toBe('stale-token')
})

test('N07 successful recovery clears both warning surfaces @golden', async ({
  electronApp,
  orcaPage,
  codexUsage
}, info) => {
  const scope = { electronApp, orcaPage, codexUsage }
  await warningReady(scope)
  await configure(orcaPage, codexUsage.command)
  const current = await refresh(orcaPage)
  const recovered = await observe(orcaPage, info, current)
  await expect(recovered.menu).toContainText('37%')
  await expect(recovered.details).toContainText('37%')
  await expect(recovered.menu.getByRole('status')).toHaveCount(0)
  await expect(recovered.details.getByRole('status')).toHaveCount(0)
  expect(current.usageMetadata?.commandWarning).toBeUndefined()
})

test('command warning follows Chinese and English UI language @golden', async ({
  electronApp,
  orcaPage,
  codexUsage
}, info) => {
  const scope = { electronApp, orcaPage, codexUsage }
  const first = await warningReady(scope)
  const { menu, details } = await observe(orcaPage, info, first)
  await expect(menu.getByRole('status')).toContainText('网络备用查询')
  await expect(details.getByRole('status')).toContainText(unavailable)
  await orcaPage.evaluate(async () => {
    await window.__store!.getState().updateSettingsOrThrow({ uiLanguage: 'en' })
  })
  await expect(details.getByRole('status')).toContainText('Codex command is unavailable')
  await expect(details.getByRole('status')).toContainText('web fallback')
  await details.screenshot({ path: info.outputPath('details-en.png'), animations: 'disabled' })
})
