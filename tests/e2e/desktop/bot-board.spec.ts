import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, type ElectronApplication, type Page } from '@stablyai/playwright-test'
import { botItemsStoreFile } from '../../../src/main/bots/items/bot-items-input'
import { BotItemsStore } from '../../../src/main/bots/items/bot-items-store'
import { installClaudeStubForGolden } from '../golden-journeys/multi-window/multi-window-bot-golden-setup'
import {
  createRuntimeDesktopPairingOffer,
  launchPairedElectronClient
} from '../remote/paired-runtime/client-hosts/paired-electron-client'
import { closeElectronAppForE2E } from './electron-fixtures/electron-process-shutdown'
import { test } from './electron-fixtures/orca-app'
import { waitForSessionReady } from './renderer-probes/store'

const SLOW = { timeout: 30_000 }
const HOUR = 3_600_000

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
async function openItemsStore(app: ElectronApplication): Promise<BotItemsStore> {
  const userData = await app.evaluate(({ app }) => app.getPath('userData'))
  return BotItemsStore.open(botItemsStoreFile(userData))
}

function addItem(
  store: BotItemsStore,
  botId: string,
  title: string,
  status: 'planned' | 'working',
  at = Date.now()
): string {
  const chatId = `board-e2e-${botId}`
  return store.add(
    { ownerBotId: botId, chatId, source: { kind: 'home', title: null }, title, status, links: [] },
    { kind: 'bot', botId, chatId },
    at
  ).uid
}

async function openBoard(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Bot board', exact: true }).click(SLOW)
  await expect(page.locator('[data-bot-board]')).toBeVisible(SLOW)
}

test('filters, searches, pages Done, changes a status and opens an item', async ({
  electronApp,
  orcaPage: page
}) => {
  await waitForSessionReady(page)
  const ava = await createBot(page, 'Ava')
  const milo = await createBot(page, 'Milo')
  const juno = await createBot(page, 'Juno')
  const store = await openItemsStore(electronApp)
  try {
    const notes = addItem(store, ava, 'Draft the release notes', 'working')
    addItem(store, milo, 'Fix the flaky test', 'working')
    addItem(store, juno, 'Resize the hero images', 'working')
    for (let index = 30; index > 0; index--) {
      const at = Date.now() - index * HOUR
      const uid = addItem(store, ava, `Weekly summary ${index}`, 'working', at)
      const actor = { kind: 'bot' as const, botId: ava, chatId: 'board-e2e' }
      store.close(uid, 'done', undefined, actor, undefined, at)
    }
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

    await test.step('Done shows its first page until asked for more', async () => {
      await expect(titles('done')).toHaveCount(20)
      await column('done').getByRole('button', { name: 'Show 10 more' }).click()
      await expect(titles('done')).toHaveCount(30)
    })

    await test.step('one bot, then two, then all', async () => {
      await toggleBot('Milo')
      await inProgress('Fix the flaky test')
      await expect(titles('done')).toHaveCount(0)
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
      await expect(titles('done')).toHaveCount(0)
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

    await test.step('a card opens its details beside the board', async () => {
      await card.locator('[data-bot-board-open]').click()
      await expect(page.locator('[data-bot-item-title]')).toContainText('Draft the release notes')
      await expect(page.locator('[data-bot-board]')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.locator('[data-bot-item-pane]')).toHaveCount(0)
    })
  } finally {
    store.dispose()
  }
})

test("names a paired computer's bots once it goes offline and keeps this computer's", async ({
  electronApp,
  orcaPage
}, testInfo) => {
  // Two app launches, each allowed a cold start.
  test.setTimeout(300_000)
  await waitForSessionReady(orcaPage)
  const nova = await createBot(orcaPage, 'Nova')
  const hostStore = await openItemsStore(electronApp)
  try {
    addItem(hostStore, nova, 'Collect the quotes', 'working')
  } finally {
    hostStore.dispose()
  }
  const client = await launchPairedElectronClient(
    await createRuntimeDesktopPairingOffer(orcaPage),
    testInfo,
    'bot-board'
  )
  try {
    const { page } = client
    const ava = await createBot(page, 'Ava')
    const store = await openItemsStore(client.app)
    try {
      addItem(store, ava, 'Draft the release notes', 'working')
    } finally {
      store.dispose()
    }
    await openBoard(page)
    const paired = page.getByRole('button', { name: 'Collect the quotes', exact: true })
    await expect(paired).toBeVisible(SLOW)

    await closeElectronAppForE2E(electronApp)
    await expect(
      page.getByText('Not shown while their computer is offline: Nova', { exact: true })
    ).toBeVisible({ timeout: 90_000 })
    await expect(paired).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: 'Draft the release notes', exact: true })
    ).toBeVisible()
  } finally {
    await client.dispose()
  }
})
