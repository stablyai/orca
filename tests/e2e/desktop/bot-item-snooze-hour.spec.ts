import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect } from '@stablyai/playwright-test'
import { botItemsStoreFile } from '../../../src/main/bots/items/bot-items-input'
import { BotItemsStore } from '../../../src/main/bots/items/bot-items-store'
import { installClaudeStubForGolden } from '../golden-journeys/multi-window/multi-window-bot-golden-setup'
import { test } from './electron-fixtures/orca-app'
import { waitForSessionReady } from './renderer-probes/store'

const MINUTE = 60_000
const SLOW = { timeout: 30_000 }

const stubRoot = mkdtempSync(path.join(os.tmpdir(), 'orca-snooze-hour-e2e-'))
const stub = installClaudeStubForGolden(stubRoot)

test.use({
  orcaAppExtraEnv: { PATH: `${stub.binDir}${path.delimiter}${process.env.PATH ?? ''}` }
})

test.afterAll(() => rmSync(stubRoot, { recursive: true, force: true }))

// The menu reads the time as it opens, so a menu left open must not cut the saved hour short.
test('In 1 hour snoozes for an hour from the choice, by mouse, by keyboard and in Pick a time', async ({
  electronApp,
  orcaPage: page
}) => {
  await waitForSessionReady(page)
  const created = await page.evaluate(async (claude) => {
    await window.__store!.getState().updateSettings({ agentCmdOverrides: { claude } })
    return JSON.stringify(
      await window.api.runtime.call({
        method: 'bots.create',
        params: { name: 'Snooze bot', agent: 'claude' }
      })
    )
  }, stub.wrapperPath)
  const botId: string = JSON.parse(created).result.bot.id

  // Tomorrow morning: ahead of the host's clock, and far enough from midnight for a plain time label.
  const opened = new Date()
  opened.setDate(opened.getDate() + 1)
  opened.setHours(10, 0, 0, 0)
  const openedAt = opened.getTime()
  const chosenAt = openedAt + 5 * MINUTE

  const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  // Only a bot's own chat may add an item, so it goes in through the store the app reads.
  const store = BotItemsStore.open(botItemsStoreFile(userData))
  try {
    const chatId = 'snooze-hour-e2e'
    const { uid } = store.add(
      {
        ownerBotId: botId,
        chatId,
        source: { kind: 'home', title: null },
        title: 'Snooze this for an hour',
        status: 'working',
        links: []
      },
      { kind: 'bot', botId, chatId }
    )
    await page.clock.setFixedTime(openedAt)
    await electronApp.evaluate(
      ({ app }, url) => app.emit('open-url', { preventDefault: () => undefined }, url),
      `orca://bot/${botId}?botItem=1`
    )
    const header = page.locator('[data-bot-item-title]').locator('..')
    await expect(header).toContainText('Snooze this for an hour', SLOW)

    const status = header.getByRole('button', { name: 'In progress' })
    const snooze = page.getByRole('menuitem', { name: 'Snooze', exact: true })
    const hour = page.getByRole('menuitem', { name: /^In 1 hour/ })
    const submenu = page.getByRole('menu').filter({ has: hour })
    const pickerHour = page.getByRole('dialog').getByRole('button', { name: /^In 1 hour/ })

    // The hidden window paints about once a second, so an unforced click outlasts the open submenu.
    const openByMouse = async (): Promise<void> => {
      await status.click()
      await snooze.click({ force: true })
      await expect(submenu.getByRole('menuitem').first()).toHaveText(/^In 1 hour/)
    }
    const ways = [
      {
        name: 'mouse',
        open: openByMouse,
        choose: () => hour.click({ force: true })
      },
      {
        name: 'keyboard',
        open: async () => {
          await status.focus()
          await page.keyboard.press('Enter')
          await expect(snooze).toBeVisible()
          await page.keyboard.press('End')
          await expect(snooze).toBeFocused()
          await page.keyboard.press('ArrowRight')
          await expect(hour).toBeFocused()
        },
        choose: () => page.keyboard.press('Enter')
      },
      {
        name: 'Pick a time',
        open: async () => {
          await openByMouse()
          await submenu.getByRole('menuitem', { name: 'Pick a time…' }).click({ force: true })
          await expect(pickerHour).toBeVisible()
        },
        choose: () => pickerHour.click()
      }
    ]
    for (const { name, open, choose } of ways) {
      await test.step(name, async () => {
        await page.clock.setFixedTime(openedAt)
        await open()
        await page.clock.setFixedTime(chosenAt)
        await choose()
        await expect.poll(() => store.get(uid)?.snoozedUntil).toBe(chosenAt + 60 * MINUTE)
        await expect(header.getByText('Snoozed until 11:05 AM', { exact: true })).toBeVisible()
        await header.getByRole('button', { name: 'Unsnooze' }).click()
        await expect.poll(() => store.get(uid)?.snoozedUntil).toBeNull()
        await expect(header.getByText(/^Snoozed until/)).toBeHidden()
      })
    }
  } finally {
    store.dispose()
  }
})
