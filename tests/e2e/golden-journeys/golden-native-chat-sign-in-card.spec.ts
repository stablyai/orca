import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from '../desktop/electron-fixtures/orca-app'
import { expect } from '@stablyai/playwright-test'
import { waitForActiveWorktree, waitForSessionReady } from '../desktop/renderer-probes/store'

const fixtureDir = path.join(process.cwd(), 'tests', 'e2e', 'fixtures', 'golden-sign-in-claude')
const authTempDir = mkdtempSync(path.join(os.tmpdir(), 'orca-golden-sign-in-'))
const authMarkerFile = path.join(authTempDir, 'claude-signed-in')
const exitMarkerFile = path.join(authTempDir, 'claude-turn1-exited')

function isProcessGone(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch (err) {
    // Require ESRCH specifically so unrelated errors never masquerade as process exit (C3-F4).
    return typeof err === 'object' && err !== null && 'code' in err && err.code === 'ESRCH'
  }
}

function readValidExitPid(filePath: string): number | null {
  try {
    if (!existsSync(filePath)) {
      return null
    }
    const parsed = Number.parseInt(readFileSync(filePath, 'utf8').trim(), 10)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
  } catch {
    // Tolerate transient Windows ENOENT/EPERM/EBUSY races during atomic rename (C4-F3).
    return null
  }
}

function getSignInStubLaunchEnv(): NodeJS.ProcessEnv {
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
  return {
    [pathKey]: [fixtureDir, process.env[pathKey] ?? ''].filter(Boolean).join(path.delimiter),
    ORCA_E2E_SIGN_IN_AUTH_FILE: authMarkerFile,
    ORCA_E2E_SIGN_IN_EXIT_FILE: exitMarkerFile
  }
}

test.use({ launchEnv: getSignInStubLaunchEnv() })

test.afterAll(() => {
  rmSync(authTempDir, { recursive: true, force: true })
})

test('joined sign-in card recovers a refused structured submission through terminal login and explicit Send without losing composer draft', async ({
  electronApp,
  orcaPage
}) => {
  // Start signed in for Turn 1 to seed a real scrollable transcript, then expire auth before Turn 2.
  rmSync(exitMarkerFile, { force: true })
  writeFileSync(authMarkerFile, 'signed-in\n', 'utf8')
  await waitForSessionReady(orcaPage)
  await waitForActiveWorktree(orcaPage)

  await orcaPage.evaluate(async () => {
    const store = window.__store
    if (!store) {
      throw new Error('Orca store is unavailable')
    }
    await store.getState().updateSettings({
      agentDefaultSurface: 'chat',
      nativeChatProviders: { claude: true }
    })
  })

  // Open a real Claude structured native chat tab via the New tab menu.
  await orcaPage.getByRole('button', { name: 'New tab' }).click({ force: true })
  const claudeOption = orcaPage.getByRole('menuitem', { name: /^Claude(?:\s|$)/i }).first()
  await expect(claudeOption).toBeVisible({ timeout: 15_000 })
  await claudeOption.click({ force: true })

  const composer = orcaPage.locator('[data-native-chat-prompt-editor="true"]').first()
  await expect(composer).toBeVisible({ timeout: 20_000 })
  await composer.click()
  await orcaPage.keyboard.type('SETUP_SCROLLABLE_TRANSCRIPT')
  await orcaPage.keyboard.press('Enter')

  const transcript = orcaPage.locator('[data-native-chat-transcript-column]').first()
  await expect(transcript).toContainText('Checklist item 45:', { timeout: 20_000 })

  // Deterministically observe atomic PID marker, ESRCH OS teardown, and Orca idle lifecycle before Turn 2 (C3-F4).
  let turn1Pid: number | null = null
  await expect
    .poll(
      () => {
        turn1Pid = readValidExitPid(exitMarkerFile)
        return turn1Pid
      },
      { timeout: 10_000 }
    )
    .not.toBeNull()
  await expect.poll(() => isProcessGone(turn1Pid!), { timeout: 10_000 }).toBe(true)
  await expect(orcaPage.locator('[data-native-chat-critical-action="stop"]')).toHaveCount(0, {
    timeout: 10_000
  })
  rmSync(authMarkerFile, { force: true })

  // Submit Turn 2 while signed out -> real `notSignedIn` refusal returns the queued submission and appends the inline notice.
  await composer.click()
  await orcaPage.keyboard.type('Original held prompt while signed out')
  await orcaPage.keyboard.press('Enter')

  // Unconditionally verify two-surface ownership at bottom: inline notice owns Sign in, dock card is absent,
  // and the returned queued message card renders with ZERO Sign in button (Option A).
  const inlineSignIn = orcaPage.locator('[data-native-chat-inline-sign-in]').first()
  await expect(inlineSignIn).toBeVisible({ timeout: 20_000 })
  const signInCard = orcaPage.locator('[data-native-chat-sign-in-card]').first()
  await expect(signInCard).toHaveCount(0)
  const queuedList = orcaPage.getByRole('list', { name: 'Queued messages' })
  await expect(queuedList).toBeVisible({ timeout: 10_000 })
  await expect(queuedList).toContainText('Original held prompt while signed out')
  await expect(queuedList.getByRole('button', { name: /Sign in/i })).toHaveCount(0)

  // Scroll transcript to the top via real mouse wheel so the inline notice leaves viewport -> joined dock card takes ownership.
  const scroller = orcaPage.locator('[data-native-chat-scroll]').first()
  const scrollerBox = await scroller.boundingBox()
  expect(scrollerBox).toBeTruthy()
  await orcaPage.mouse.move(
    scrollerBox!.x + scrollerBox!.width / 2,
    scrollerBox!.y + scrollerBox!.height / 2
  )
  await orcaPage.mouse.wheel(0, -4000)

  await expect(signInCard).toBeVisible({ timeout: 15_000 })
  await expect(signInCard).toHaveAttribute('data-sign-in-state', 'signedOut')
  await expect(signInCard).toContainText("Claude isn't signed in")
  await expect(signInCard).not.toContainText('Claude is signed in')

  // Unconditionally verify Show details & Copy error produce identical redacted text with zero `[redacted:` tags.
  const moreBtn = signInCard.getByRole('button', { name: 'More actions' })
  await expect(moreBtn).toBeVisible({ timeout: 5_000 })
  await moreBtn.click()
  const showDetailsItem = orcaPage
    .locator('[data-native-chat-joined-card-portal] [role="menuitem"]', {
      hasText: /Show details/i
    })
    .first()
  await expect(showDetailsItem).toBeVisible({ timeout: 5_000 })
  await showDetailsItem.click()

  const detailsPre = orcaPage.locator('[data-native-chat-sign-in-details] pre').first()
  await expect(detailsPre).toBeVisible({ timeout: 5_000 })
  const detailsText = (await detailsPre.textContent()) ?? ''
  expect(detailsText.length).toBeGreaterThan(0)
  expect(detailsText).not.toMatch(/\[redacted/i)

  const priorClipboard = await electronApp.evaluate(({ clipboard }) => clipboard.readText())
  try {
    await moreBtn.click()
    const copyErrorItem = orcaPage
      .locator('[data-native-chat-joined-card-portal] [role="menuitem"]', {
        hasText: /Copy error/i
      })
      .first()
    await expect(copyErrorItem).toBeVisible({ timeout: 5_000 })
    await copyErrorItem.click()
    await expect
      .poll(() => electronApp.evaluate(({ clipboard }) => clipboard.readText()), {
        timeout: 5_000
      })
      .toBe(detailsText)
  } finally {
    await electronApp.evaluate(({ clipboard }, text) => clipboard.writeText(text), priorClipboard)
  }

  // Type a separate unsent draft in the composer to prove it survives terminal login + explicit Send dispatch.
  await composer.click()
  await orcaPage.keyboard.type('Unsent draft preserved across login')
  await expect(composer).toContainText('Unsent draft preserved across login')

  // Click Sign in on the joined dock card -> opens terminal and runs `claude auth login` -> writes auth marker.
  const tabsBeforeLogin = await orcaPage.locator('[data-testid="sortable-tab"]').count()
  await signInCard.getByRole('button', { name: 'Sign in' }).click()
  await expect.poll(() => existsSync(authMarkerFile), { timeout: 20_000 }).toBe(true)
  const tabsAfterLogin = await orcaPage.locator('[data-testid="sortable-tab"]').count()
  expect(tabsAfterLogin).toBe(tabsBeforeLogin + 1)

  // Return to the Claude chat tab -> card is neutral ("Finish signing in to Claude"), NEVER "Signed in".
  const claudeChatTab = orcaPage
    .locator('[data-testid="sortable-tab"]', { hasText: /SETUP_SCROLLABLE_TRANSCRIPT|Claude/i })
    .first()
  await claudeChatTab.click()

  await expect(signInCard).toBeVisible({ timeout: 15_000 })
  await expect(signInCard).toHaveAttribute('data-sign-in-state', 'unconfirmed')
  await expect(signInCard).toContainText('Finish signing in to Claude')
  await expect(signInCard).not.toContainText('Claude is signed in')

  // Clicking Sign in again while unconfirmed refocuses the existing login terminal tab (no duplicate tab).
  await signInCard.getByRole('button', { name: 'Sign in' }).click()
  await expect(claudeChatTab).not.toHaveAttribute('data-active', 'true', { timeout: 5_000 })
  expect(await orcaPage.locator('[data-testid="sortable-tab"]').count()).toBe(tabsAfterLogin)
  await claudeChatTab.click()
  await expect(signInCard).toBeVisible({ timeout: 10_000 })

  // Click explicit Send on the joined sign-in card (inline or inside More) -> steers the held returned card.
  const inlineSendBtn = signInCard.getByRole('button', { name: /Send/i })
  if ((await inlineSendBtn.count()) > 0 && (await inlineSendBtn.first().isVisible())) {
    await inlineSendBtn.first().click()
  } else {
    await moreBtn.click()
    await orcaPage
      .locator('[data-native-chat-joined-card-portal] [role="menuitem"]', { hasText: /Send/i })
      .first()
      .click()
  }

  // Original held prompt is delivered and answered; unsent composer draft remains intact; joined card clears.
  await expect(transcript).toContainText(
    'GOLDEN_SIGN_IN_REPLY: Original held prompt while signed out',
    { timeout: 20_000 }
  )
  await expect(composer).toContainText('Unsent draft preserved across login')
  await expect(signInCard).toHaveCount(0, { timeout: 15_000 })
})
