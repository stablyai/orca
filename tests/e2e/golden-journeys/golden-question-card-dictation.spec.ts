import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, type Locator, type Page } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import {
  ensureTerminalVisible,
  waitForActiveWorktree,
  waitForSessionReady
} from '../desktop/renderer-probes/store'
import { installClaudeStubForGolden } from './multi-window/multi-window-bot-golden-setup'

const SLOW = { timeout: 30_000 }
const RELEASE = 'e2e:release-pick'

const stubRoot = mkdtempSync(path.join(os.tmpdir(), 'orca-question-dictation-e2e-'))
const stub = installClaudeStubForGolden(stubRoot)

test.use({
  orcaAppExtraEnv: { PATH: `${stub.binDir}${path.delimiter}${process.env.PATH ?? ''}` }
})

test.afterAll(() => rmSync(stubRoot, { recursive: true, force: true }))

/** Holds the 200 ms wait a pick makes before it sends itself, until `releasePick`. */
async function holdPick(page: Page): Promise<void> {
  await page.evaluate((release) => {
    const { setTimeout: start, clearTimeout: stop } = window
    const held = new Map<number, () => void>()
    let nextId = -1
    Object.assign(window, {
      setTimeout: (run: () => void, ms?: number, ...args: unknown[]) => {
        if (ms !== 200) {
          return start(run, ms, ...args)
        }
        held.set(nextId, run)
        return nextId--
      },
      clearTimeout: (id?: number) => {
        if (id === undefined || !held.delete(id)) {
          stop(id)
        }
      }
    })
    window.addEventListener(
      release,
      () => {
        Object.assign(window, { setTimeout: start, clearTimeout: stop })
        held.forEach((run) => run())
      },
      { once: true }
    )
  }, RELEASE)
}

const releasePick = (page: Page): Promise<void> =>
  page.evaluate((release) => void window.dispatchEvent(new Event(release)), RELEASE)

test('@golden a picked answer never sends itself once dictation starts', async ({
  electronApp,
  orcaPage: page
}) => {
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await ensureTerminalVisible(page)
  // Voice setup and the model check stay open, so nothing is downloaded or recorded.
  await electronApp.evaluate(({ ipcMain }) => {
    for (const channel of ['speech:getCatalog', 'speech:getModelStates']) {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, () => new Promise(() => {}))
    }
  })
  await page.evaluate(async (claude) => {
    await window.__store?.getState().updateSettings({
      nativeChatProviders: { claude: true, codex: true },
      defaultTuiAgent: 'claude',
      claudeCodeThemeSyncOffer: 'settled',
      agentCmdOverrides: { claude }
    })
  }, stub.wrapperPath)
  await page.getByRole('button', { name: 'New tab', exact: true }).last().click({ force: true })
  await page
    .getByRole('menuitem', { name: /^Claude(?:\s|$)/i })
    .first()
    .click({ force: true })
  const chat = page.locator('[data-native-chat-root="true"]').last()
  const card = chat.locator('[data-native-chat-question-card]')
  const ask = async (question: string): Promise<void> => {
    await chat.getByRole('textbox').click(SLOW)
    await page.keyboard.type(`ask: ${question}|${question} one|${question} two`)
    await page.keyboard.press('Enter')
    await expect(card).toBeVisible(SLOW)
  }
  const option = (name: string): Locator => card.getByRole('button', { name })
  const expectAnswered = (name: string): Promise<void> =>
    expect(chat.getByText(`Answered: ${name}`, { exact: true })).toBeVisible(SLOW)
  // Only a card that sent nothing by itself can still change its answer.
  const expectOnlySubmitSends = async (question: string): Promise<void> => {
    await expect(card.getByRole('textbox')).toBeFocused()
    await releasePick(page)
    await holdPick(page)
    await option(`${question} two`).click()
    await card.getByRole('button', { name: 'Submit', exact: true }).click()
    await expectAnswered(`${question} two`)
    await releasePick(page)
  }

  await ask('Plain')
  await holdPick(page)
  await option('Plain one').click()
  await releasePick(page)
  await expectAnswered('Plain one')

  // Voice is off, so the mic only opens its setup.
  await ask('Mic')
  await holdPick(page)
  await option('Mic one').click()
  await card.getByRole('button', { name: 'Start voice input' }).click()
  await expectOnlySubmitSends('Mic')

  await page.evaluate(async () => {
    const { settings, updateSettings } = window.__store!.getState()
    await updateSettings({ voice: { ...settings!.voice!, enabled: true, sttModel: 'held' } })
  })
  await ask('Shortcut')
  await holdPick(page)
  await option('Shortcut one').click()
  await page.keyboard.press('ControlOrMeta+E')
  await expectOnlySubmitSends('Shortcut')
})
