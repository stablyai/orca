import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, type ElectronApplication, type Page } from '@stablyai/playwright-test'
import { botItemsStoreFile } from '../../../src/main/bots/items/bot-items-input'
import { BotItemsStore } from '../../../src/main/bots/items/bot-items-store'
import { installClaudeStubForGolden } from '../golden-journeys/multi-window/multi-window-bot-golden-setup'
import { test } from './electron-fixtures/orca-app'
import { waitForSessionReady } from './renderer-probes/store'

const SLOW = { timeout: 30_000 }

const stubRoot = mkdtempSync(path.join(os.tmpdir(), 'orca-bot-board-e2e-'))
const stub = installClaudeStubForGolden(stubRoot)

test.use({
  orcaAppExtraEnv: { PATH: `${stub.binDir}${path.delimiter}${process.env.PATH ?? ''}` }
})

test.afterAll(() => rmSync(stubRoot, { recursive: true, force: true }))

async function createBot(page: Page, name: string): Promise<string> {
  const created = await page.evaluate(
    async ({ claude, name }) => {
      await window.__store!.getState().updateSettings({ agentCmdOverrides: { claude } })
      return JSON.stringify(
        await window.api.runtime.call({
          method: 'bots.create',
          params: { name, agent: 'claude' }
        })
      )
    },
    { claude: stub.wrapperPath, name }
  )
  return JSON.parse(created).result.bot.id
}

// Only a bot's own chat may add an item, so items go in through the store the app reads.
async function itemsFile(app: ElectronApplication): Promise<string> {
  return botItemsStoreFile(await app.evaluate(({ app }) => app.getPath('userData')))
}

async function openItemsStore(app: ElectronApplication): Promise<BotItemsStore> {
  return BotItemsStore.open(await itemsFile(app))
}

function addItem(
  store: BotItemsStore,
  botId: string,
  title: string,
  status: 'planned' | 'working'
): string {
  const chatId = `board-e2e-${botId}`
  return store.add(
    { ownerBotId: botId, chatId, source: { kind: 'home', title: null }, title, status, links: [] },
    { kind: 'bot', botId, chatId }
  ).uid
}

async function openBoard(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Bot board', exact: true }).click(SLOW)
  await expect(page.locator('[data-bot-board]')).toBeVisible(SLOW)
}

test('filters, searches and moves bot cards', async ({ electronApp, orcaPage: page }) => {
  await waitForSessionReady(page)
  const ava = await createBot(page, 'Ava')
  const milo = await createBot(page, 'Milo')
  const juno = await createBot(page, 'Juno')
  const store = await openItemsStore(electronApp)
  try {
    const notes = addItem(store, ava, 'Draft the release notes', 'working')
    addItem(store, milo, 'Fix the flaky test', 'working')
    addItem(store, juno, 'Resize the hero images', 'working')
    await openBoard(page)
    const column = (id: string) => page.locator(`[data-bot-board-column="${id}"]`)
    const titles = (id: string) => column(id).locator('[data-bot-board-open]')
    const inProgress = async (...expected: string[]): Promise<void> => {
      await expect
        .poll(async () => (await titles('working').allInnerTexts()).sort(), SLOW)
        .toEqual(expected)
    }
    const toggleBot = async (name: string): Promise<void> => {
      await page.locator('[data-rail-page-filter]').click()
      await page.getByRole('menuitemcheckbox', { name }).click()
      await page.keyboard.press('Escape')
    }
    const everything = ['Draft the release notes', 'Fix the flaky test', 'Resize the hero images']
    await inProgress(...everything)

    await test.step('one bot, then two, then all', async () => {
      await toggleBot('Milo')
      await inProgress('Fix the flaky test')
      await toggleBot('Juno')
      await inProgress('Fix the flaky test', 'Resize the hero images')
      await toggleBot('Milo')
      await toggleBot('Juno')
      await inProgress(...everything)
    })

    await test.step('search by title', async () => {
      const search = page.locator('[data-rail-page-search-field] input')
      await search.fill('hero')
      await inProgress('Resize the hero images')
      await search.fill('')
      await inProgress(...everything)
    })

    const card = page.locator(`[data-bot-board-item="${notes}"]`)
    await test.step('a status change reaches the bot and moves the card', async () => {
      await card.getByRole('button', { name: /^Change status of/ }).click()
      await page.getByRole('menuitem', { name: 'Done', exact: true }).click()
      await expect.poll(() => store.get(notes)?.status).toBe('done')
      await inProgress('Fix the flaky test', 'Resize the hero images')
      await expect(column('done').locator(`[data-bot-board-item="${notes}"]`)).toBeVisible()
    })
  } finally {
    store.dispose()
  }
})
