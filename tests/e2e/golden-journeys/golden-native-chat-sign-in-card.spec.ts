import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from '../desktop/electron-fixtures/orca-app'
import { expect } from '@stablyai/playwright-test'
import { waitForActiveWorktree, waitForSessionReady } from '../desktop/renderer-probes/store'

const fixtureDir = path.join(process.cwd(), 'tests', 'e2e', 'fixtures', 'golden-sign-in-codex')
const authTempDir = mkdtempSync(path.join(os.tmpdir(), 'orca-golden-sign-in-'))
const authMarkerFile = path.join(authTempDir, 'codex-signed-in')

function getSignInStubLaunchEnv(): NodeJS.ProcessEnv {
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
  return {
    [pathKey]: [fixtureDir, process.env[pathKey] ?? ''].filter(Boolean).join(path.delimiter),
    ORCA_E2E_SIGN_IN_AUTH_FILE: authMarkerFile
  }
}

test.use({ launchEnv: getSignInStubLaunchEnv() })

test.afterAll(() => {
  rmSync(authTempDir, { recursive: true, force: true })
})

test('joined sign-in card recovers a signed-out structured chat through terminal login without losing composer draft', async ({
  orcaPage
}) => {
  rmSync(authMarkerFile, { force: true })
  await waitForSessionReady(orcaPage)
  await waitForActiveWorktree(orcaPage)

  await orcaPage.evaluate(async () => {
    const store = window.__store
    if (!store) {
      throw new Error('Orca store is unavailable')
    }
    await store.getState().updateSettings({
      agentDefaultSurface: 'chat',
      nativeChatProviders: { codex: true }
    })
  })

  // Open a real Codex structured native chat tab via the New tab menu.
  await orcaPage.getByRole('button', { name: 'New tab' }).click({ force: true })
  const codexOption = orcaPage.getByRole('menuitem', { name: /^Codex(?:\s|$)/i }).first()
  await expect(codexOption).toBeVisible({ timeout: 15_000 })
  await codexOption.click({ force: true })

  // Wait for the real structured chat composer and the joined sign-in card from `requiresOpenaiAuth: true`.
  const composer = orcaPage.locator('[data-native-chat-prompt-editor="true"]').first()
  await expect(composer).toBeVisible({ timeout: 20_000 })

  const signInCard = orcaPage.locator('[data-native-chat-sign-in-card]').first()
  await expect(signInCard).toBeVisible({ timeout: 20_000 })
  await expect(signInCard).toHaveAttribute('data-sign-in-state', 'signedOut')
  await expect(signInCard).toContainText("Codex isn't signed in")
  await expect(signInCard).not.toContainText(/signed in\./i)

  // Keep a draft in the composer before clicking Sign in to prove it survives sign-in handoff.
  await composer.click()
  await orcaPage.keyboard.type('Draft kept during sign-in')
  await expect(composer).toContainText('Draft kept during sign-in')

  // Click Sign in on the joined card -> opens terminal and runs `codex login` -> writes auth marker.
  const tabsBeforeLogin = await orcaPage.locator('[data-testid="sortable-tab"]').count()
  await signInCard.getByRole('button', { name: 'Sign in' }).click()
  await expect.poll(() => existsSync(authMarkerFile), { timeout: 20_000 }).toBe(true)
  const tabsAfterLogin = await orcaPage.locator('[data-testid="sortable-tab"]').count()
  expect(tabsAfterLogin).toBe(tabsBeforeLogin + 1)

  // Return to the Codex chat tab via real tab click -> card is neutral ("Finish signing in to Codex"), NEVER "Signed in".
  const codexChatTab = orcaPage
    .locator('[data-testid="sortable-tab"]', { hasText: /Codex/i })
    .first()
  await codexChatTab.click()

  await expect(signInCard).toBeVisible({ timeout: 15_000 })
  await expect(signInCard).toHaveAttribute('data-sign-in-state', 'unconfirmed')
  await expect(signInCard).toContainText('Finish signing in to Codex')
  await expect(signInCard).not.toContainText('Codex is signed in')

  // Clicking Sign in again while unconfirmed refocuses the existing login terminal tab (no duplicate tab).
  await signInCard.getByRole('button', { name: 'Sign in' }).click()
  await expect(codexChatTab).not.toHaveAttribute('data-active', 'true', { timeout: 5_000 })
  expect(await orcaPage.locator('[data-testid="sortable-tab"]').count()).toBe(tabsAfterLogin)
  await codexChatTab.click()
  await expect(signInCard).toBeVisible({ timeout: 10_000 })

  // Composer draft is still intact; submitting now succeeds against the signed-in stub app-server.
  await expect(composer).toContainText('Draft kept during sign-in')
  await composer.click()
  await orcaPage.keyboard.press('Enter')

  await expect(orcaPage.locator('[data-native-chat-transcript-column]')).toContainText(
    'GOLDEN_SIGN_IN_CODEX_REPLY',
    { timeout: 20_000 }
  )
  await expect(signInCard).toHaveCount(0, { timeout: 15_000 })
})
