import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, type Page } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import { startClaudeChatFromNewTabMenu } from '../golden-journeys/golden-claude-chat'
import {
  createRuntimeDesktopPairingOffer,
  launchPairedElectronClient
} from '../remote/paired-runtime/client-hosts/paired-electron-client'

const SLOW = { timeout: 45_000 }
const TARGET = process.env.QA_TARGET ?? 'candidate'
const OUTPUT_DIR = process.env.QA_OUTPUT_DIR || path.join(process.cwd(), 'test-results', 'qa-abd-output')
mkdirSync(OUTPUT_DIR, { recursive: true })

const stubRoot = mkdtempSync(path.join(os.tmpdir(), 'orca-qa-abd-stubs-'))
const stubBinDir = path.join(stubRoot, 'bin')
const stubStateDir = path.join(stubRoot, 'state')
mkdirSync(stubBinDir, { recursive: true })
mkdirSync(stubStateDir, { recursive: true })

function installStubWrapper(name: 'claude' | 'codex' | 'agy', scriptName: string): string {
  const scriptPath = path.join(process.cwd(), 'tests', 'e2e', 'qa-abd', 'stubs', scriptName)
  if (process.platform === 'win32') {
    const wrapperPath = path.join(stubBinDir, `${name}.cmd`)
    writeFileSync(
      wrapperPath,
      `@echo off\r\n"${process.execPath}" "${scriptPath}" "${stubStateDir}" %*\r\n`
    )
    return wrapperPath
  }
  const wrapperPath = path.join(stubBinDir, name)
  writeFileSync(
    wrapperPath,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)} ${JSON.stringify(stubStateDir)} "$@"\n`
  )
  chmodSync(wrapperPath, 0o755)
  return wrapperPath
}

const claudeWrapper = installStubWrapper('claude', 'qa-claude-stub.cjs')
const codexWrapper = installStubWrapper('codex', 'qa-codex-stub.cjs')
const agyWrapper = installStubWrapper('agy', 'qa-agy-stub.cjs')

test.use({
  orcaAppExtraEnv: {
    DO_NOT_TRACK: '1',
    ORCA_TELEMETRY_DISABLED: '1',
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
    HTTP_PROXY: 'http://127.0.0.1:1',
    HTTPS_PROXY: 'http://127.0.0.1:1',
    NO_PROXY: '127.0.0.1,localhost,::1',
    PATH: `${stubBinDir}${path.delimiter}${process.env.PATH ?? ''}`
  }
})

test.afterAll(() => {
  rmSync(stubRoot, { recursive: true, force: true })
})

function makeFakeJwt(claims: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
  return `${header}.${payload}.sig`
}

function makeFakeCodexAuth(accountId: string, label: string): string {
  const exp = Math.floor(Date.now() / 1000) + 30 * 86_400
  const token = makeFakeJwt({
    exp,
    email: label,
    'https://api.openai.com/auth': {
      chatgpt_plan_type: 'plus',
      chatgpt_account_id: `ws-${accountId}`,
      chatgpt_user_id: `usr-${accountId}`
    }
  })
  return JSON.stringify(
    {
      tokens: {
        access_token: token,
        id_token: token,
        refresh_token: `ref-${accountId}`,
        account_id: `ws-${accountId}`
      }
    },
    null,
    2
  )
}

function makeFakeAgyCredential(subject: string, tokenSuffix: string): string {
  const idToken = makeFakeJwt({
    iss: 'https://accounts.google.com',
    sub: subject,
    email_verified: false
  })
  return JSON.stringify({
    auth_method: 'oauth-personal',
    id_token: idToken,
    token: {
      access_token: `fake-agy-access-${tokenSuffix}`,
      token_type: 'Bearer',
      refresh_token: `fake-agy-refresh-${tokenSuffix}`,
      expiry: new Date(Date.now() + 30 * 86_400_000).toISOString()
    }
  })
}

function writePrivateAgyTokenFile(homeDir: string, contents: string): string {
  const dir = path.join(homeDir, '.gemini', 'antigravity-cli')
  mkdirSync(dir, { recursive: true })
  const tokenPath = path.join(dir, 'antigravity-oauth-token')
  writeFileSync(tokenPath, contents, { mode: 0o600 })
  if (process.platform === 'win32') {
    const user = process.env.USERNAME || process.env.USER || ''
    try {
      execFileSync(
        'icacls',
        [
          tokenPath,
          '/inheritance:r',
          '/grant:r',
          '*S-1-5-18:(F)',
          '*S-1-5-32-544:(F)',
          ...(user ? [`${user}:(F)`] : [])
        ],
        { stdio: 'pipe' }
      )
    } catch (error) {
      console.warn('[qa-abd] icacls failed:', error)
    }
  } else {
    chmodSync(tokenPath, 0o600)
  }
  return tokenPath
}

function writeClaudeProfileFiles(
  userDataDir: string,
  accountId: string,
  label: string,
  sharedProjectsDir: string,
  state: 'healthy' | 'signed-out' | 'unreadable'
): string {
  const home = path.join(userDataDir, 'claude-profiles', accountId, 'home')
  mkdirSync(home, { recursive: true })
  const projectsLink = path.join(home, 'projects')
  if (home !== path.dirname(sharedProjectsDir) && !existsSync(projectsLink)) {
    symlinkSync(sharedProjectsDir, projectsLink, 'junction')
  }
  const stateFile = path.join(home, '.claude.json')
  const credsFile = path.join(home, '.credentials.json')
  if (state === 'healthy') {
    writeFileSync(
      stateFile,
      JSON.stringify({
        oauthAccount: {
          emailAddress: label,
          accountUuid: `uuid-${accountId}`,
          organizationUuid: `org-${accountId}`
        }
      })
    )
    writeFileSync(
      credsFile,
      JSON.stringify({
        claudeAiOauth: {
          accessToken: `fake-claude-access-${accountId}`,
          refreshToken: `fake-claude-refresh-${accountId}`,
          expiresAt: Date.now() + 86_400_000,
          refreshTokenExpiresAt: Date.now() + 30 * 86_400_000,
          subscriptionType: 'max',
          rateLimitTier: 'default_claude_max_5x'
        }
      })
    )
  } else if (state === 'signed-out') {
    writeFileSync(stateFile, JSON.stringify({}))
    rmSync(credsFile, { force: true })
  } else {
    writeFileSync(stateFile, '{')
    rmSync(credsFile, { force: true })
  }
  return home
}

function seedCodexAccountHome(
  userDataDir: string,
  accountId: string,
  label: string
): { home: string; authPath: string } {
  const home = path.join(userDataDir, 'codex-accounts', accountId, 'home')
  mkdirSync(home, { recursive: true })
  writeFileSync(path.join(home, '.orca-managed-home'), `${accountId}\n`, 'utf8')
  const authPath = path.join(home, 'auth.json')
  writeFileSync(authPath, makeFakeCodexAuth(accountId, label), 'utf8')
  writeFileSync(path.join(home, '.credentials.json'), JSON.stringify({ token: 'demo-tool-login' }), 'utf8')
  return { home, authPath }
}

async function openAccountsSettings(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = window.__store?.getState()
    state?.openSettingsTarget({ pane: 'accounts', repoId: null })
    state?.openSettingsPage()
  })
  await expect(page.locator('[data-settings-pane="accounts"], h1, h2').first()).toBeVisible(SLOW)
  await page.waitForTimeout(400)
}

async function setUiLanguage(page: Page, lang: 'en' | 'de'): Promise<void> {
  await page.evaluate(async (uiLanguage) => {
    await window.__store?.getState().updateSettings({ uiLanguage })
  }, lang)
  await expect
    .poll(() => page.evaluate(() => document.documentElement.lang), { timeout: 15_000 })
    .toMatch(new RegExp(`^${lang}`, 'i'))
  await page.waitForTimeout(300)
}

async function closeSettingsToTerminal(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__store?.getState().setActiveView('terminal')
  })
  await page.waitForTimeout(250)
}

async function saveShot(page: Page, name: string): Promise<string> {
  const filePath = path.join(OUTPUT_DIR, `${name}.png`)
  await page.screenshot({ path: filePath })
  return filePath
}

test('real-app verification of A, B, and D', async ({ electronApp, orcaPage }, testInfo) => {
  test.setTimeout(300_000)

  const paths = await electronApp.evaluate(({ app }) => ({
    userData: app.getPath('userData'),
    home: app.getPath('home')
  }))

  const results: Record<string, unknown> = {
    platform: process.platform,
    target: TARGET,
    telemetryEnvOff:
      process.env.DO_NOT_TRACK === '1' && process.env.ORCA_TELEMETRY_DISABLED === '1',
    userDataDirName: path.basename(paths.userData),
    cases: {} as Record<string, unknown>,
    screenshots: [] as string[],
    failures: [] as string[]
  }
  const cases = results.cases as Record<string, unknown>
  const screenshots = results.screenshots as string[]
  const failures = results.failures as string[]

  const now = Date.now()
  let pairedClient: Awaited<ReturnType<typeof launchPairedElectronClient>> | null = null

  try {
  // Seed 3 Claude accounts sharing a projects dir + 2 Codex accounts.
  const alphaHome = path.join(paths.userData, 'claude-profiles', 'alpha', 'home')
  const sharedProjectsDir = path.join(alphaHome, 'projects')
  mkdirSync(sharedProjectsDir, { recursive: true })
  writeClaudeProfileFiles(paths.userData, 'alpha', 'alpha-demo', sharedProjectsDir, 'healthy')
  writeClaudeProfileFiles(paths.userData, 'bravo', 'bravo-demo', sharedProjectsDir, 'healthy')
  writeClaudeProfileFiles(paths.userData, 'charlie', 'charlie-demo', sharedProjectsDir, 'healthy')

  const codexOne = seedCodexAccountHome(paths.userData, 'codex-one', 'codex-one-demo')
  const codexTwo = seedCodexAccountHome(paths.userData, 'codex-two', 'codex-two-demo')

  await orcaPage.evaluate(
    async ({ nowTs, claudeCmd, codexCmd, agyCmd, codexOneHome, codexTwoHome }) => {
      await window.__store?.getState().updateSettings({
        uiLanguage: 'en',
        nativeChatProviders: { claude: true, codex: true, antigravity: true },
        nativeChatAutoContinueAfterUsageLimit: true,
        automaticAccountSwitching: true,
        claudeCodeThemeSyncOffer: 'settled',
        claudeOAuthUsageEnabled: false,
        defaultTuiAgent: 'claude',
        agentCmdOverrides: {
          claude: claudeCmd,
          codex: codexCmd,
          antigravity: agyCmd
        },
        claudeManagedAccounts: [
          {
            id: 'alpha',
            email: 'alpha-demo',
            authMethod: 'subscription-oauth',
            managedAuthPath: '',
            createdAt: nowTs,
            lastAuthenticatedAt: nowTs,
            updatedAt: nowTs
          },
          {
            id: 'bravo',
            email: 'bravo-demo',
            authMethod: 'subscription-oauth',
            managedAuthPath: '',
            createdAt: nowTs,
            lastAuthenticatedAt: nowTs,
            updatedAt: nowTs
          },
          {
            id: 'charlie',
            email: 'charlie-demo',
            authMethod: 'subscription-oauth',
            managedAuthPath: '',
            createdAt: nowTs,
            lastAuthenticatedAt: nowTs,
            updatedAt: nowTs
          }
        ],
        activeClaudeManagedAccountId: 'alpha',
        activeClaudeManagedAccountIdsByRuntime: { host: 'alpha', wsl: {} },
        codexManagedAccounts: [
          {
            id: 'codex-one',
            email: 'codex-one-demo',
            managedHomePath: codexOneHome,
            providerAccountId: 'usr-codex-one',
            workspaceAccountId: 'ws-codex-one',
            createdAt: nowTs,
            lastAuthenticatedAt: nowTs,
            updatedAt: nowTs
          },
          {
            id: 'codex-two',
            email: 'codex-two-demo',
            managedHomePath: codexTwoHome,
            providerAccountId: 'usr-codex-two',
            workspaceAccountId: 'ws-codex-two',
            createdAt: nowTs,
            lastAuthenticatedAt: nowTs,
            updatedAt: nowTs
          }
        ],
        activeCodexManagedAccountId: 'codex-one',
        activeCodexManagedAccountIdsByRuntime: { host: 'codex-one', wsl: {} }
      })
      await window.__store?.getState().updateSettings({
        providerAccountOrder: {
          claude: ['alpha', 'bravo', 'charlie'],
          codex: ['codex-one', 'codex-two']
        }
      })
    },
    {
      nowTs: now,
      claudeCmd: claudeWrapper,
      codexCmd: codexWrapper,
      agyCmd: agyWrapper,
      codexOneHome: codexOne.home,
      codexTwoHome: codexTwo.home
    }
  )

  const seededCheck = await orcaPage.evaluate(() => {
    const s = window.__store?.getState().settings
    return {
      claudeCount: s?.claudeManagedAccounts?.length ?? 0,
      codexCount: s?.codexManagedAccounts?.length ?? 0,
      activeClaude: s?.activeClaudeManagedAccountId ?? null,
      autoSwitch: s?.automaticAccountSwitching ?? false
    }
  })
  expect(seededCheck).toEqual({
    claudeCount: 3,
    codexCount: 2,
    activeClaude: 'alpha',
    autoSwitch: true
  })

  // =========================================================================
  // CASE A: Claude chat at limit with 3 saved accounts + continues on reset
  // =========================================================================
  const limitControlPath = path.join(stubStateDir, 'claude-limit-control.json')

  async function runClaudeLimitScenario(
    label: string,
    opts: {
      charlieState: 'healthy' | 'signed-out' | 'unreadable'
      pausedCharlie: boolean
      limitCharlie: boolean
      charlieOffsetSec?: number
      expectWord: 'available' | 'saved'
      waitForContinue?: boolean
      screenshotName?: string
    }
  ) {
    writeClaudeProfileFiles(paths.userData, 'charlie', 'charlie-demo', sharedProjectsDir, opts.charlieState)
    writeFileSync(
      limitControlPath,
      JSON.stringify(
        {
          limitAccounts: {
            alpha: { offsetSec: 120, remainingHits: 1 },
            bravo: { offsetSec: 120, remainingHits: 1 },
            ...(opts.limitCharlie
              ? { charlie: { offsetSec: opts.charlieOffsetSec ?? 8, remainingHits: 1 } }
              : {})
          }
        },
        null,
        2
      )
    )
    await orcaPage.evaluate(
      async ({ pausedCharlie }) => {
        await window.__store?.getState().updateSettings({
          activeClaudeManagedAccountId: 'alpha',
          activeClaudeManagedAccountIdsByRuntime: { host: 'alpha', wsl: {} },
          pausedAccounts: pausedCharlie ? { claude: ['charlie'] } : { claude: [] },
          accountCooldowns: { claude: {} },
          accountFallbackCooldowns: { claude: {} },
          automaticAccountSwitchHandledCuts: { claude: [] }
        })
      },
      { pausedCharlie: opts.pausedCharlie }
    )

    await closeSettingsToTerminal(orcaPage)
    await startClaudeChatFromNewTabMenu(orcaPage, claudeWrapper)
    const chat = orcaPage.locator('[data-native-chat-root="true"]').last()
    const composer = chat.getByRole('textbox').last()
    await expect(composer).toBeVisible(SLOW)
    await composer.click()
    await composer.fill(`Run scenario ${label}`)
    await composer.press('Enter')

    // Wait for alpha -> bravo (and in A4 -> charlie) to hit their limits and display Orca's waiting note.
    const noteRegex = /All (available|saved) Claude accounts are out of usage/i
    await expect(chat).toContainText(noteRegex, { timeout: 60_000 })
    const chatText = await chat.innerText()
    const match = chatText.match(/All (?:available|saved) Claude accounts are out of usage[^\n]*/i)
    const noticeLine = match?.[0] ?? ''

    if (opts.screenshotName) {
      screenshots.push(await saveShot(orcaPage, opts.screenshotName))
    }

    let continuedAfterReset: boolean | null = null
    if (opts.waitForContinue) {
      await expect(chat).toContainText('Continued after reset.', { timeout: 60_000 })
      continuedAfterReset = true
    }

    const expectedPhrase =
      TARGET === 'candidate'
        ? `All ${opts.expectWord} Claude accounts are out of usage`
        : 'All saved Claude accounts are out of usage'
    const ok =
      noticeLine.toLowerCase().includes(expectedPhrase.toLowerCase()) &&
      (!opts.waitForContinue || continuedAfterReset === true)

    cases[label] = {
      noticeLine,
      expectedPhrase,
      continuedAfterReset,
      ok
    }
    if (!ok) {
      failures.push(`${label}: got "${noticeLine}", expected "${expectedPhrase}"`)
    }
  }

  await runClaudeLimitScenario('A1_signedOut', {
    charlieState: 'signed-out',
    pausedCharlie: false,
    limitCharlie: false,
    expectWord: 'available',
    screenshotName: 'A-available-signed-out'
  })

  await runClaudeLimitScenario('A2_paused', {
    charlieState: 'healthy',
    pausedCharlie: true,
    limitCharlie: false,
    expectWord: 'available'
  })

  await runClaudeLimitScenario('A3_unreadableLogin', {
    charlieState: 'unreadable',
    pausedCharlie: false,
    limitCharlie: false,
    expectWord: 'available'
  })

  await runClaudeLimitScenario('A4_allFullAndContinues', {
    charlieState: 'healthy',
    pausedCharlie: false,
    limitCharlie: true,
    charlieOffsetSec: 8,
    expectWord: 'saved',
    waitForContinue: true
  })

  // Clear limit control & restore healthy Claude accounts for Case B & D.
  rmSync(limitControlPath, { force: true })
  writeClaudeProfileFiles(paths.userData, 'charlie', 'charlie-demo', sharedProjectsDir, 'healthy')
  await orcaPage.evaluate(async () => {
    await window.__store?.getState().updateSettings({
      pausedAccounts: { claude: [] },
      accountCooldowns: { claude: {} },
      accountFallbackCooldowns: { claude: {} },
      activeClaudeManagedAccountId: 'alpha',
      activeClaudeManagedAccountIdsByRuntime: { host: 'alpha', wsl: {} }
    })
  })

  // =========================================================================
  // CASE D (Part 1): Save Antigravity accounts first so usage menu has agy too
  // =========================================================================
  const agyTokenAlpha = makeFakeAgyCredential('demo-sub-alpha', 'alpha')
  const agyTokenBravo = makeFakeAgyCredential('demo-sub-bravo', 'bravo')
  writePrivateAgyTokenFile(paths.home, agyTokenAlpha)

  await openAccountsSettings(orcaPage)
  const saveAgyBtn = orcaPage.getByRole('button', { name: /^Save$/i }).first()
  await expect(saveAgyBtn).toBeVisible(SLOW)
  await saveAgyBtn.click()
  await orcaPage.waitForTimeout(800)

  // Save second Antigravity account.
  writePrivateAgyTokenFile(paths.home, agyTokenBravo)
  // Trigger refresh of Antigravity accounts via list or reload settings.
  await closeSettingsToTerminal(orcaPage)
  await openAccountsSettings(orcaPage)
  await expect(orcaPage.getByRole('button', { name: /^Save$/i }).first()).toBeVisible(SLOW)
  await orcaPage.getByRole('button', { name: /^Save$/i }).first().click()
  await orcaPage.waitForTimeout(800)

  // Trigger a usage refresh so Codex and Antigravity appear in the usage menu alongside Claude.
  await orcaPage.evaluate(async () => {
    await window.api.rateLimits?.refresh?.(['claude', 'codex', 'antigravity'])
  })
  await orcaPage.waitForTimeout(1500)

  // =========================================================================
  // CASE B: Usage menu and account list at 600 px, 500 px, ~480 px, ~430 px (via zoom)
  // =========================================================================
  await closeSettingsToTerminal(orcaPage)

  const bWidths = [
    { key: 'B_600px', winWidth: 600, winHeight: 760, zoomLevel: 0, expectListFits: true, targetAccount: 'bravo', targetLabel: 'bravo-demo', shot: 'B-usage-menu-600' },
    { key: 'B_500px', winWidth: 864, winHeight: 900, zoomLevel: 3, expectListFits: true, targetAccount: 'charlie', targetLabel: 'charlie-demo', shot: 'B-usage-menu-500' },
    { key: 'B_480px', winWidth: 830, winHeight: 900, zoomLevel: 3, expectListFits: true, targetAccount: 'alpha', targetLabel: 'alpha-demo', shot: 'B-usage-menu-480' },
    { key: 'B_430px', winWidth: 890, winHeight: 900, zoomLevel: 4, expectListFits: false, targetAccount: 'bravo', targetLabel: 'bravo-demo', shot: 'B-usage-menu-430' }
  ] as const

  for (const cfg of bWidths) {
    await electronApp.evaluate(
      ({ BrowserWindow }, { w, h }) => {
        const win = BrowserWindow.getAllWindows()[0]
        win?.setMinimumSize(500, 500)
        win?.setContentSize(w, h)
      },
      { w: cfg.winWidth, h: cfg.winHeight }
    )
    await orcaPage.evaluate((level) => {
      window.api.ui.setZoomLevel(level)
    }, cfg.zoomLevel)
    await orcaPage.waitForTimeout(450)

    const innerWidth = await orcaPage.evaluate(() => window.innerWidth)
    const trigger = orcaPage.locator('[data-usage-trigger]').first()
    await expect(trigger).toBeVisible(SLOW)
    await trigger.click()

    const mainMenu = orcaPage.locator('[role="menu"]').first()
    await expect(mainMenu).toBeVisible(SLOW)
    await orcaPage.waitForTimeout(250)

    // Hover/open Claude's submenu item.
    const claudeRow = mainMenu.locator('[role="menuitem"]', { hasText: /Claude/i }).first()
    await expect(claudeRow).toBeVisible(SLOW)
    await claudeRow.hover()
    await orcaPage.waitForTimeout(300)
    const subMenu = orcaPage.locator('[role="menu"]').nth(1)
    if (!(await subMenu.isVisible().catch(() => false))) {
      await claudeRow.focus()
      await orcaPage.keyboard.press('ArrowRight')
      await orcaPage.waitForTimeout(350)
    }
    await expect(subMenu).toBeVisible(SLOW)

    const metrics = await orcaPage.evaluate(() => {
      const menus = [...document.querySelectorAll('[role="menu"]')]
      const menuEl = menus[0] as HTMLElement | undefined
      const subEl = menus[1] as HTMLElement | undefined
      if (!menuEl || !subEl) {
        return null
      }
      const mr = menuEl.getBoundingClientRect()
      const sr = subEl.getBoundingClientRect()
      const clipped: Array<{ text: string; scrollW: number; clientW: number }> = []
      for (const item of menuEl.querySelectorAll('[role="menuitem"]')) {
        for (const el of item.querySelectorAll('span, div')) {
          const text = (el.textContent ?? '').trim()
          if (!text || el.children.length > 0) continue
          const style = getComputedStyle(el)
          const r = el.getBoundingClientRect()
          if (r.width === 0) continue
          const overflow = (el as HTMLElement).scrollWidth > (el as HTMLElement).clientWidth + 1
          const pastMenu = r.right > mr.right + 1
          // Check specifically agent names and percentages.
          if (
            (overflow && style.textOverflow === 'ellipsis' && /^(Claude|Codex|Antigravity|\d+%)$/.test(text)) ||
            pastMenu
          ) {
            clipped.push({
              text,
              scrollW: (el as HTMLElement).scrollWidth,
              clientW: (el as HTMLElement).clientWidth
            })
          }
        }
      }
      return {
        innerWidth: window.innerWidth,
        menuRect: { left: Math.round(mr.left), right: Math.round(mr.right), width: Math.round(mr.width) },
        subRect: { left: Math.round(sr.left), right: Math.round(sr.right), width: Math.round(sr.width) },
        overlapsMenu: sr.left < mr.right - 2 && sr.right > mr.left + 2,
        subFitsViewport: sr.right <= window.innerWidth - 4,
        menuFitsViewport: mr.left >= 0 && mr.right <= window.innerWidth + 1,
        clipped
      }
    })

    screenshots.push(await saveShot(orcaPage, cfg.shot))

    // Click the target account in the submenu and confirm Orca switches to it.
    const accountOption = subMenu.getByText(cfg.targetLabel, { exact: false }).first()
    await expect(accountOption).toBeVisible(SLOW)
    if (TARGET === 'candidate' && cfg.expectListFits) {
      await accountOption.click()
    } else {
      await accountOption.click({ position: { x: 10, y: 10 }, force: true })
    }
    await expect
      .poll(
        () => orcaPage.evaluate(() => window.__store?.getState().settings?.activeClaudeManagedAccountId),
        { timeout: 15_000 }
      )
      .toBe(cfg.targetAccount)

    // Close menu if still open.
    await orcaPage.keyboard.press('Escape')
    await orcaPage.waitForTimeout(200)

    const ok = Boolean(
      metrics &&
        metrics.clipped.length === 0 &&
        !metrics.overlapsMenu &&
        metrics.menuFitsViewport &&
        (TARGET !== 'candidate' || !cfg.expectListFits || metrics.subFitsViewport)
    )
    cases[cfg.key] = {
      innerWidth,
      zoomLevel: cfg.zoomLevel,
      metrics,
      clickedAccountSwitchedTo: cfg.targetAccount,
      ok
    }
    if (!ok) {
      failures.push(`${cfg.key}: metrics=${JSON.stringify(metrics)}`)
    }
  }

  // Restore standard window size & zoom for Case D.
  await electronApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win?.setContentSize(1280, 900)
  })
  await orcaPage.evaluate(() => {
    window.api.ui.setZoomLevel(0)
  })
  await orcaPage.waitForTimeout(300)

  // =========================================================================
  // CASE D3: Start a real Codex chat on codex-one before removing codex-one
  // =========================================================================
  await orcaPage.evaluate(async () => {
    await window.__store?.getState().updateSettings({
      nativeChatProviders: { claude: true, codex: true, antigravity: true },
      activeCodexManagedAccountId: 'codex-one',
      activeCodexManagedAccountIdsByRuntime: { host: 'codex-one', wsl: {} }
    })
  })
  await closeSettingsToTerminal(orcaPage)
  await orcaPage.getByRole('button', { name: 'New tab', exact: true }).last().click()
  const codexMenuItem = orcaPage.getByRole('menuitem', { name: /^Codex(?:\s|$)/i }).first()
  await expect(codexMenuItem).toBeVisible(SLOW)
  await codexMenuItem.click({ force: true })
  const codexChat = orcaPage.locator('[data-native-chat-root="true"]').last()
  const codexComposer = codexChat.getByRole('textbox').last()
  await expect(codexComposer).toBeVisible(SLOW)
  await codexComposer.click()
  await codexComposer.fill('Remember this Codex chat after removal')
  await codexComposer.press('Enter')
  await expect(codexChat).toContainText('Codex stub reply kept after account removal.', SLOW)

  const codexTabId = await orcaPage.evaluate(() => {
    const st = window.__store?.getState()
    const wt = st?.activeWorktreeId
    const tabs = wt ? st?.unifiedTabsByWorktree[wt] ?? [] : []
    return tabs.at(-1)?.id ?? null
  })

  const rolloutBefore = (() => {
    const sessionsDir = path.join(codexOne.home, 'sessions', '2027', '01', '02')
    if (!existsSync(sessionsDir)) return null
    const files = readdirSync(sessionsDir).filter((f) => f.endsWith('.jsonl'))
    return files[0] ? path.join(sessionsDir, files[0]) : null
  })()

  // =========================================================================
  // CASE D1, D2 (local), D3 (actual Codex removal), D4 (Antigravity) in EN & DE
  // =========================================================================
  // Trigger Antigravity drift naturally: start a real agy process while bravo is active, then select alpha, then restore bravo's token file.
  // First open an agy terminal so Orca's AgyAccountSelection tracks a running agy on bravo.
  await orcaPage.evaluate(async () => {
    await window.__store?.getState().updateSettings({
      nativeChatProviders: { claude: true, codex: true, antigravity: false }
    })
  })
  await orcaPage.getByRole('button', { name: 'New tab', exact: true }).last().click()
  const agyMenuItem = orcaPage.getByRole('menuitem', { name: /^Antigravity(?:\s|$)/i }).first()
  if (await agyMenuItem.isVisible({ timeout: 5_000 }).catch(() => false)) {
    await agyMenuItem.click({ force: true })
    await orcaPage.waitForTimeout(1500)
  }

  // Open Accounts settings and switch Antigravity to the first saved account (while agy terminal ran on the second).
  await openAccountsSettings(orcaPage)
  const agySwitchBtn = orcaPage
    .locator('[data-settings-section], section')
    .filter({ hasText: /Antigravity/i })
    .locator('[data-account-switch]')
    .first()
  if (await agySwitchBtn.isVisible({ timeout: 5_000 }).catch(() => false)) {
    await agySwitchBtn.scrollIntoViewIfNeeded()
    await agySwitchBtn.click({ force: true })
    await orcaPage.waitForTimeout(800)
  } else {
    const fallbackAgySwitch = orcaPage
      .locator('[data-account-card]')
      .filter({ hasText: /Saved Google account|Gespeichertes Google-Konto/i })
      .locator('[data-account-switch]')
      .first()
    if (await fallbackAgySwitch.count()) {
      await fallbackAgySwitch.scrollIntoViewIfNeeded()
      await fallbackAgySwitch.click({ force: true })
      await orcaPage.waitForTimeout(800)
    }
  }
  // Now simulate the earlier running agy writing bravo's login back to disk -> launchesUse = alpha!
  writePrivateAgyTokenFile(paths.home, agyTokenBravo)

  // Launch a paired second Orca for D2 remote Codex remove dialog!
  try {
    const offer = await createRuntimeDesktopPairingOffer(orcaPage)
    pairedClient = await launchPairedElectronClient(offer, testInfo, 'Hub Machine', {
      extraEnv: {
        DO_NOT_TRACK: '1',
        ORCA_TELEMETRY_DISABLED: '1',
        HTTP_PROXY: 'http://127.0.0.1:1',
        HTTPS_PROXY: 'http://127.0.0.1:1',
        NO_PROXY: '127.0.0.1,localhost,::1'
      }
    })
  } catch (error) {
    cases.D2_pairedSetupError = String(error)
  }

  for (const lang of ['en', 'de'] as const) {
    await setUiLanguage(orcaPage, lang)
    await openAccountsSettings(orcaPage)

    // D1: Switch Claude account in chat setting vs terminal setting.
    await orcaPage.evaluate(async () => {
      await window.__store?.getState().updateSettings({
        nativeChatProviders: { claude: true, codex: true, antigravity: true },
        activeClaudeManagedAccountId: 'alpha',
        activeClaudeManagedAccountIdsByRuntime: { host: 'alpha', wsl: {} }
      })
    })
    await orcaPage.waitForTimeout(350)
    const bravoCard = orcaPage.locator('[data-saved-account="bravo"]').first()
    await expect(bravoCard).toBeVisible(SLOW)
    await bravoCard.hover()
    await bravoCard.locator('[data-account-switch]').click({ force: true })
    const toastLocator = orcaPage.locator('[data-sonner-toast]').last()
    await expect(toastLocator).toBeVisible(SLOW)
    const claudeChatToast = (await toastLocator.innerText()).trim()
    if (lang === 'en') {
      screenshots.push(await saveShot(orcaPage, 'D-claude-switch-chat-en'))
    }

    await orcaPage.evaluate(async () => {
      await window.__store?.getState().updateSettings({
        nativeChatProviders: { claude: false, codex: true, antigravity: true }
      })
    })
    await orcaPage.waitForTimeout(350)
    const alphaCard = orcaPage.locator('[data-saved-account="alpha"]').first()
    await expect(alphaCard).toBeVisible(SLOW)
    await alphaCard.hover()
    await alphaCard.locator('[data-account-switch]').click({ force: true })
    await expect(toastLocator).toBeVisible(SLOW)
    await orcaPage.waitForTimeout(350)
    const claudeTerminalToast = (await toastLocator.innerText()).trim()

    cases[`D1_claudeSwitch_${lang}`] = {
      chatToast: claudeChatToast,
      terminalToast: claudeTerminalToast
    }

    // D2: Codex remove dialog on THIS computer.
    const codexOneCard = orcaPage.locator('[data-saved-account="codex-one"]').first()
    await expect(codexOneCard).toBeVisible(SLOW)
    await codexOneCard.hover()
    const codexRowMenuBtn = codexOneCard.getByRole('button').last()
    await codexRowMenuBtn.click({ force: true })
    const removeMenuItem = orcaPage.getByRole('menuitem', { name: lang === 'en' ? /Remove/i : /Entfernen/i }).first()
    await expect(removeMenuItem).toBeVisible(SLOW)
    await removeMenuItem.click()
    const dialog = orcaPage.getByRole('dialog').last()
    await expect(dialog).toBeVisible(SLOW)
    const codexLocalDialogText = (await dialog.innerText()).trim()
    if (lang === 'en') {
      screenshots.push(await saveShot(orcaPage, 'D-codex-remove-local-en'))
    }
    cases[`D2_codexRemoveLocal_${lang}`] = { dialogText: codexLocalDialogText }
    await dialog.getByRole('button', { name: lang === 'en' ? /Cancel/i : /Abbrechen/i }).click()
    await expect(dialog).toBeHidden(SLOW)

    // D2 (paired): Codex remove dialog on a paired second Orca (modern >= 1.4.262, older 1.4.261, and unknown version).
    if (pairedClient) {
      await setUiLanguage(pairedClient.page, lang)
      await openAccountsSettings(pairedClient.page)
      const hubBtn = pairedClient.page.getByRole('button', { name: /Hub Machine/i }).first()
      if (await hubBtn.isVisible({ timeout: 3_000 }).catch(() => false)) {
        await hubBtn.click()
        await pairedClient.page.waitForTimeout(500)
      }
      const readPairedRemoveDialog = async (shotName?: string): Promise<string | null> => {
        const remoteCard = pairedClient!.page.locator('[data-saved-account="codex-two"]').first()
        if (!(await remoteCard.isVisible({ timeout: 10_000 }).catch(() => false))) {
          return null
        }
        await remoteCard.hover()
        await remoteCard.getByRole('button').last().click({ force: true })
        await pairedClient!.page
          .getByRole('menuitem', { name: lang === 'en' ? /Remove/i : /Entfernen/i })
          .first()
          .click()
        const remoteDialog = pairedClient!.page.getByRole('dialog').last()
        await expect(remoteDialog).toBeVisible(SLOW)
        const text = (await remoteDialog.innerText()).trim()
        if (shotName) {
          screenshots.push(await saveShot(pairedClient!.page, shotName))
        }
        await remoteDialog
          .getByRole('button', { name: lang === 'en' ? /Cancel/i : /Abbrechen/i })
          .click()
        await expect(remoteDialog).toBeHidden(SLOW)
        return text
      }

      const modernText = await readPairedRemoveDialog(
        lang === 'en' ? 'D-codex-remove-paired-modern-en' : undefined
      )

      const originalStatus = await pairedClient.page.evaluate((envId) => {
        const st = window.__store?.getState()
        const entry = st?.runtimeStatusByEnvironmentId?.get(envId)
        return entry ? JSON.parse(JSON.stringify(entry)) : null
      }, pairedClient.environmentId)

      let oldVersionText: string | null = null
      let unknownVersionText: string | null = null
      if (originalStatus) {
        await pairedClient.page.evaluate(
          ({ envId, base }) => {
            window.__store?.getState().setRuntimeEnvironmentStatus(envId, {
              ...base,
              status: { ...(base.status ?? {}), appVersion: '1.4.261' }
            })
          },
          { envId: pairedClient.environmentId, base: originalStatus }
        )
        await pairedClient.page.waitForTimeout(250)
        oldVersionText = await readPairedRemoveDialog(
          lang === 'en' ? 'D-codex-remove-paired-old-en' : undefined
        )

        await pairedClient.page.evaluate(
          ({ envId, base }) => {
            const nextStatus = { ...(base.status ?? {}) }
            delete nextStatus.appVersion
            window.__store?.getState().setRuntimeEnvironmentStatus(envId, {
              ...base,
              status: nextStatus
            })
          },
          { envId: pairedClient.environmentId, base: originalStatus }
        )
        await pairedClient.page.waitForTimeout(250)
        unknownVersionText = await readPairedRemoveDialog()

        await pairedClient.page.evaluate(
          ({ envId, base }) => {
            window.__store?.getState().setRuntimeEnvironmentStatus(envId, base)
          },
          { envId: pairedClient.environmentId, base: originalStatus }
        )
      }

      cases[`D2_codexRemovePaired_${lang}`] = {
        modernDialogText: modernText,
        oldVersionDialogText: oldVersionText,
        unknownVersionDialogText: unknownVersionText
      }
    }

    // D4: Antigravity rows — chat setting, terminal setting, stand-in AGY_ADC_AUTH.
    const readAgySection = async () => {
      await closeSettingsToTerminal(orcaPage)
      await openAccountsSettings(orcaPage)
      await orcaPage.waitForTimeout(900)
      return orcaPage.evaluate(() => {
        const heading = [...document.querySelectorAll('h2, h3, [data-settings-section]')].find((el) =>
          /Antigravity/i.test(el.textContent ?? '')
        )
        const container = heading?.closest('section') ?? heading?.parentElement?.parentElement ?? document.body
        container.scrollIntoView({ block: 'center' })
        return (container.textContent ?? '').replace(/\s+/g, ' ').trim()
      })
    }

    await orcaPage.evaluate(async () => {
      await window.__store?.getState().updateSettings({
        nativeChatProviders: { claude: true, codex: true, antigravity: true },
        agentDefaultEnv: { antigravity: {} }
      })
    })
    const agyChatText = await readAgySection()
    if (lang === 'en') {
      screenshots.push(await saveShot(orcaPage, 'D-antigravity-chat-en'))
    }

    await orcaPage.evaluate(async () => {
      await window.__store?.getState().updateSettings({
        nativeChatProviders: { claude: true, codex: true, antigravity: false },
        agentDefaultEnv: { antigravity: {} }
      })
    })
    const agyTerminalText = await readAgySection()
    if (lang === 'de') {
      screenshots.push(await saveShot(orcaPage, 'D-antigravity-terminal-de'))
    }

    await orcaPage.evaluate(async () => {
      await window.__store?.getState().updateSettings({
        nativeChatProviders: { claude: true, codex: true, antigravity: true },
        agentDefaultEnv: { antigravity: { AGY_ADC_AUTH: '1' } }
      })
    })
    const agyAdcText = await readAgySection()
    if (lang === 'en') {
      screenshots.push(await saveShot(orcaPage, 'D-antigravity-adc-en'))
    }

    const noNoteUnderAdc =
      !/Chats use this account|New terminals use this account|Chats verwenden dieses Konto|Für neue Terminals|Neue Terminals verwenden es|New agy launches use this account|Neue agy-Starts verwenden dieses Konto/i.test(
        agyAdcText
      )

    cases[`D4_antigravity_${lang}`] = {
      chatText: agyChatText.slice(0, 600),
      terminalText: agyTerminalText.slice(0, 600),
      adcText: agyAdcText.slice(0, 600),
      noNoteUnderAdc
    }
    if (TARGET === 'candidate' && !noNoteUnderAdc) {
      failures.push(`D4_antigravity_${lang}: unexpected account use note under AGY_ADC_AUTH`)
    }

    // Clear AGY_ADC_AUTH after check.
    await orcaPage.evaluate(async () => {
      await window.__store?.getState().updateSettings({
        agentDefaultEnv: { antigravity: {} }
      })
    })
  }

  // =========================================================================
  // CASE D3 (Actual Removal): Remove codex-one and verify its chat stays & opens
  // =========================================================================
  await setUiLanguage(orcaPage, 'en')
  await openAccountsSettings(orcaPage)
  const codexOneRemoveCard = orcaPage.locator('[data-saved-account="codex-one"]').first()
  await expect(codexOneRemoveCard).toBeVisible(SLOW)
  await codexOneRemoveCard.hover()
  await codexOneRemoveCard.getByRole('button').last().click({ force: true })
  await orcaPage.getByRole('menuitem', { name: /Remove/i }).first().click()
  const confirmDialog = orcaPage.getByRole('dialog').last()
  await expect(confirmDialog).toBeVisible(SLOW)
  await confirmDialog.getByRole('button', { name: /Remove account/i }).click()
  await expect(confirmDialog).toBeHidden(SLOW)
  await expect
    .poll(
      () =>
        orcaPage.evaluate(
          () =>
            window.__store
              ?.getState()
              .settings?.codexManagedAccounts?.some((a) => a.id === 'codex-one') ?? false
        ),
      { timeout: 15_000 }
    )
    .toBe(false)

  const authDeleted = !existsSync(codexOne.authPath)
  const rolloutStillExists = Boolean(rolloutBefore && existsSync(rolloutBefore))

  // Close and reopen the Codex chat tab (if supported) to verify the kept chat genuinely reopens!
  await closeSettingsToTerminal(orcaPage)
  if (codexTabId) {
    await orcaPage.evaluate((tabId) => {
      const st = window.__store?.getState()
      const wt = st?.activeWorktreeId
      if (!st || !wt) return
      if (typeof st.closeUnifiedTab === 'function' && typeof st.reopenClosedTab === 'function') {
        st.closeUnifiedTab(tabId)
        st.reopenClosedTab(wt)
      } else {
        st.activateTab(tabId, { worktreeId: wt })
      }
    }, codexTabId)
  }
  const reopenedCodexChat = orcaPage.locator('[data-native-chat-root="true"]').last()
  await expect(reopenedCodexChat).toContainText(
    'Codex stub reply kept after account removal.',
    SLOW
  )
  screenshots.push(await saveShot(orcaPage, 'D-codex-chat-kept'))

  cases.D3_codexRemoveKeepsChat = {
    authDeleted,
    rolloutStillExists,
    chatVisibleAfterRemove: true,
    ok: authDeleted && rolloutStillExists
  }
  if (!authDeleted || !rolloutStillExists) {
    failures.push(`D3_codexRemoveKeepsChat: authDeleted=${authDeleted}, rolloutStillExists=${rolloutStillExists}`)
  }

  } finally {
    if (pairedClient) {
      await pairedClient.dispose().catch(() => undefined)
    }
    writeFileSync(path.join(OUTPUT_DIR, 'qa-results.json'), `${JSON.stringify(results, null, 2)}\n`)
    console.log('QA_RESULTS_SUMMARY', JSON.stringify({ target: TARGET, platform: process.platform, failures }))
  }
  expect(failures, `Failures on ${process.platform} (${TARGET}):\n${failures.join('\n')}`).toEqual([])
})
