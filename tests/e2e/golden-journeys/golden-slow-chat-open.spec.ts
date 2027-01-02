import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  expect,
  type ElectronApplication,
  type Locator,
  type Page
} from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import {
  ensureTerminalVisible,
  waitForActiveWorktree,
  waitForSessionReady
} from '../desktop/renderer-probes/store'
import { installClaudeStubForGolden } from './multi-window/multi-window-bot-golden-setup'

const SLOW = { timeout: 30_000 }

const stubRoot = mkdtempSync(path.join(os.tmpdir(), 'orca-slow-chat-e2e-'))
const stub = installClaudeStubForGolden(stubRoot)

test.use({
  launchEnv: { PATH: `${stub.binDir}${path.delimiter}${process.env.PATH ?? ''}` }
})

test.afterAll(() => rmSync(stubRoot, { recursive: true, force: true }))

async function openClaudeChat(page: Page): Promise<Locator> {
  await page.evaluate(async (claude) => {
    await window.__store?.getState().updateSettings({
      nativeChatProviders: { claude: true, codex: true },
      defaultTuiAgent: 'claude',
      claudeCodeThemeSyncOffer: 'settled',
      agentCmdOverrides: { claude }
    })
  }, stub.wrapperPath)
  await page.getByRole('button', { name: 'New tab', exact: true }).last().click({ force: true })
  const claudeItem = page.getByRole('menuitem', { name: /^Claude(?:\s|$)/i }).first()
  await expect(claudeItem).toBeVisible(SLOW)
  await claudeItem.click({ force: true })
  const chat = page.locator('[data-native-chat-root="true"]:visible')
  await expect(chat.getByRole('textbox')).toBeVisible(SLOW)
  return chat
}

/** Makes the host's replies slow from here on: each older page takes a second, and a chat's newest
 *  rows wait for the returned call. */
async function slowChatReads(app: ElectronApplication): Promise<() => Promise<void>> {
  await app.evaluate(({ ipcMain }) => {
    type InvokeHandler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron stores ipcMain.handle callbacks in _invokeHandlers on ipcMain.
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, InvokeHandler> })
      ._invokeHandlers
    const slow = (channel: string, delayOf: (request: string) => Promise<void> | null): void => {
      const answer = handlers.get(channel)!
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, async (event, ...args: unknown[]) => {
        await delayOf(JSON.stringify(args[0]))
        return answer(event, ...args)
      })
    }
    const newestRows = new Promise<void>((resolve) =>
      ipcMain.once('slow-chat-test:newest', () => resolve())
    )
    slow('runtime:subscribe', (request) =>
      request.includes('"agentSession.subscribe"') ? newestRows : null
    )
    // ast-grep-ignore: test-no-real-time-wait -- the slow connection itself; nothing waits on its length
    const second = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 1000))
    slow('runtime:call', (request) =>
      request.includes('"agentSession.history"') && request.includes('"before"') ? second() : null
    )
  })
  return () =>
    app.evaluate(({ ipcMain }) => {
      ipcMain.emit('slow-chat-test:newest')
    })
}

type Seen = { signs: string[]; failures: string[]; mostBlank: number; farthestFromTop: number }

declare global {
  // oxlint-disable-next-line typescript-eslint/consistent-type-definitions -- declaration merging requires interface
  interface Window {
    __slowChatSeen?: Seen
  }
}

/** From the next load's first rows on, keeps what each frame showed: every change of loading sign, every line about
 *  a failure, the largest share of the pane without messages, and how far a short page stood from the top. */
async function watchChatFromNextLoad(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen: Seen = { signs: [], failures: [], mostBlank: 0, farthestFromTop: 0 }
    window.__slowChatSeen = seen
    let lastSigns = ''
    let started = false
    const look = (): void => {
      requestAnimationFrame(look)
      const transcript = [
        ...document.querySelectorAll<HTMLElement>('[data-native-chat-scroll]')
      ].find((element) => element.checkVisibility())
      const rows = transcript?.querySelector('[data-native-chat-transcript-column]')
      started ||= Boolean(rows?.textContent)
      if (!transcript || !started) {
        return
      }
      const view = transcript.getBoundingClientRect()
      const signs = [...document.querySelectorAll<HTMLElement>('[role="status"]')]
        .filter((sign) => {
          const box = sign.getBoundingClientRect()
          return sign.checkVisibility() && box.bottom > view.top && box.top < view.bottom
        })
        .map((sign) => sign.innerText.trim())
        .filter((text) => /^Loading (?:latest|earlier) messages/.test(text))
        .join(' + ')
      if (signs && signs !== lastSigns) {
        seen.signs.push(signs)
      }
      lastSigns = signs
      if (!rows?.textContent) {
        return
      }
      for (const line of transcript.innerText.match(/.*failed.*/g) ?? []) {
        if (!seen.failures.includes(line)) {
          seen.failures.push(line)
        }
      }
      const { top, bottom } = rows.getBoundingClientRect()
      if (transcript.scrollHeight <= transcript.clientHeight) {
        const inset = rows.parentElement!
        const contentTop =
          inset.getBoundingClientRect().top + Number.parseFloat(getComputedStyle(inset).paddingTop)
        seen.farthestFromTop = Math.max(seen.farthestFromTop, Math.abs(top - contentTop))
      }
      const shown = Math.min(bottom, view.bottom) - Math.max(top, view.top)
      seen.mostBlank = Math.max(seen.mostBlank, 1 - shown / view.height)
    }
    look()
  })
}

/** The share of the transcript's height without messages, above or below them. */
function blankShare(chat: Locator): Promise<number> {
  return chat.locator('[data-native-chat-scroll]').evaluate((transcript) => {
    const view = transcript.getBoundingClientRect()
    const rows = transcript
      .querySelector('[data-native-chat-transcript-column]')!
      .getBoundingClientRect()
    return 1 - (Math.min(rows.bottom, view.bottom) - Math.max(rows.top, view.top)) / view.height
  })
}

test('@golden a slow chat opens at the top, then fills its pane, with one loading sign at a time and no old failures', async ({
  electronApp,
  orcaPage: page
}) => {
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await ensureTerminalVisible(page)
  // Tall, so the first page leaves it well over half blank whatever the font.
  await page.setViewportSize({ width: 1280, height: 1200 })
  const chat = await openClaudeChat(page)
  const send = async (prompt: string, reply: string): Promise<void> => {
    await chat.getByRole('textbox').click()
    await page.keyboard.insertText(prompt)
    await page.keyboard.press('Enter')
    await expect(chat.getByText(reply, { exact: true })).toBeVisible(SLOW)
    await expect(chat.locator('[data-native-chat-critical-action="stop"]')).toBeHidden(SLOW)
  }
  await send('Explain it with a long-reply', 'Turn 1: what changed')
  // Longer than the first page (up to 500 own rows), so a cold open starts partway through this request.
  await send('commands: 540\nreply: Every part is checked.', 'Every part is checked.')
  await send('reply: You are welcome.', 'You are welcome.')

  const sendNewestRows = await slowChatReads(electronApp)
  await watchChatFromNextLoad(page)
  await page.reload()
  await expect(chat.getByText('You are welcome.', { exact: true })).toBeVisible(SLOW)
  const latestSign = chat.getByText('Loading latest messages…')
  await expect(latestSign).toBeVisible()

  // Soft, so one run names each part of a slow open that broke.
  const reader = expect.configure({ soft: true })
  expect(await blankShare(chat), 'the chat opens on a short page').toBeGreaterThan(0.5)

  await sendNewestRows()
  await reader
    .poll(() => blankShare(chat), {
      message: 'older messages fill the pane once the newest have landed'
    })
    .toBeLessThan(0.5)
  const firstRequest = chat.getByText('Explain it with a long-reply', { exact: true })
  await expect(firstRequest).toBeAttached()
  await expect(latestSign).toBeHidden()
  await expect(chat.getByText('Loading earlier messages…')).toBeHidden()
  const seen = await page.evaluate(() => window.__slowChatSeen!)
  expect(seen.mostBlank, 'the chat opened on a short page').toBeGreaterThan(0.5)
  reader(seen.farthestFromTop, 'a short page starts at the top in every frame').toBeLessThan(1)
  // An older page can outlast the first sign, so its own may follow.
  reader(seen.signs.join(', then '), 'one loading sign at a time, each shown once').toMatch(
    /^Loading latest messages…(?:, then Loading earlier messages…)?$/
  )
  reader(seen.failures, 'failures of the partly loaded request stay folded').toEqual([])

  // They were there to show: opening that request lists them.
  await chat.getByRole('button', { name: 'Toggle turn details' }).click()
  await expect(chat.getByText(/failed/).first()).toBeVisible()
})
