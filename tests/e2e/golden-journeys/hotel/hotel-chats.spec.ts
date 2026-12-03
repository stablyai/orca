// Hotel with structured chats and bots in the real app. The provider is the repository's stream-json
// Claude stub (no account, no network); chats come from the real `agentSession.create` method and bots
// from the owner's real `bots.create`, so the chat tabs, bot homes (folder workspaces), inventory and
// Hotel are the app's own.
import path from 'node:path'
import { mkdirSync } from 'node:fs'
import { expect, type Page } from '@stablyai/playwright-test'
import { test } from '../../desktop/electron-fixtures/orca-app'
import { startHiddenRendererFrameCapture } from '../../desktop/electron-fixtures/hidden-renderer-frame-capture'
import {
  ensureTerminalVisible,
  getActiveTabType,
  waitForActiveWorktree,
  waitForSessionReady
} from '../../desktop/renderer-probes/store'
import {
  closeHotelMenu,
  declineThemeOffer,
  evidenceDir,
  HOTEL,
  hotelMenuChoices,
  openHotelFromMenu,
  openHotelMenu,
  pickHotelMenu,
  quietIsolatedProfile,
  residentCount,
  sizeHiddenWindow
} from './hotel-native-drivers'
import {
  chatsBeside,
  createBot,
  createStructuredChat,
  expectChatShown,
  startBotSideChat,
  useClaudeStub
} from './hotel-chats'

/** The active tab's content and entity, in whichever workspace is active. */
async function activeTab(page: Page): Promise<string> {
  return page.evaluate(() => {
    const state = window.__store!.getState()
    const worktree = state.activeWorktreeId!
    const activeIds = (state.groupsByWorktree?.[worktree] ?? []).map((group) => group.activeTabId)
    const tab = (state.unifiedTabsByWorktree[worktree] ?? []).find((entry) =>
      activeIds.includes(entry.id)
    )
    return tab ? `${tab.contentType}:${tab.entityId}` : 'none'
  })
}

/** The chat a resident's card names, by the tab it reveals. */
async function cardChat(page: Page): Promise<string> {
  const pane =
    (await page.locator(`${HOTEL} [data-hotel-card]`).getAttribute('data-hotel-resident-pane')) ??
    ''
  const tabId = /\|([^:]+):/.exec(pane)?.[1] ?? ''
  return page.evaluate(
    (tabId) =>
      Object.values(window.__store!.getState().unifiedTabsByWorktree)
        .flat()
        .find((tab) => tab.id === tabId)?.entityId ?? `no tab ${tabId}`,
    tabId
  )
}

/** Every tab in every workspace, by content type, so "never spawns" can be checked exactly. */
async function tabCensus(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Object.values(window.__store!.getState().unifiedTabsByWorktree)
      .flat()
      .map((tab) => `${tab.contentType}:${tab.entityId}`)
      .sort()
  )
}

test.describe('Hotel with structured chats and bots', () => {
  test('shows concurrent bot chats and a structured chat, filters by bot, opens the existing chat', async ({
    electronApp,
    orcaPage: page
  }, testInfo) => {
    // A stub chat, two bots and a side chat, each awaited up to 60 s: more than the 120 s default.
    test.setTimeout(240_000)
    const out = evidenceDir(testInfo)
    mkdirSync(testInfo.outputDir, { recursive: true })
    const shot = async (name: string): Promise<void> => {
      await declineThemeOffer(page)
      await page.screenshot({ path: path.join(out, name) })
    }
    await waitForSessionReady(page)
    const worktreeId = await waitForActiveWorktree(page)
    await ensureTerminalVisible(page)
    await quietIsolatedProfile(page)
    await sizeHiddenWindow(electronApp)
    const stopCapture = await startHiddenRendererFrameCapture(page)
    try {
      await useClaudeStub(page, path.join(testInfo.outputDir, 'stub'))
      // A structured chat whose turn keeps running (the stub's "stream-load" prompt).
      const sessionId = await createStructuredChat(page, worktreeId, 'stream-load the parser plan')
      await expect
        .poll(async () => (await tabCensus(page)).some((tab) => tab.includes(sessionId)), {
          timeout: 30_000,
          message: 'the structured chat has no tab'
        })
        .toBe(true)
      // Two bots, each with its own Home Chat: its first turn has run once each has a status row.
      const atlasId = await createBot(page, 'Atlas', '#e0733a')
      await createBot(page, 'Borealis', '#3a8ee0')
      const chatRows = (): Promise<number> =>
        page.evaluate(
          () =>
            [...window.__store!.getState().agentStatusByPaneKey.keys()].filter((key) =>
              key.startsWith('structured-agent-session-')
            ).length
        )
      await expect.poll(chatRows, { timeout: 60_000 }).toBe(3)
      // One bot, two chats at once: Atlas's Home Chat and a new chat beside it, started the way the
      // app's "new chat" for a bot does. Asked again, it reuses that chat while it is still empty.
      const atlasSide = await startBotSideChat(page, atlasId)
      expect(await startBotSideChat(page, atlasId)).toBe(atlasSide)
      // Its tab follows the host's session list.
      let atlasChats: string[] = []
      await expect
        .poll(async () => (atlasChats = await chatsBeside(page, atlasSide)).length, {
          timeout: 30_000
        })
        .toBe(2)
      const atlasHome = atlasChats.find((chat) => chat !== atlasSide)!
      await expect.poll(chatRows, { timeout: 60_000 }).toBe(4)
      // The new chat is given work through its own composer, as the owner would, so both of Atlas's
      // chats are live at once (an empty chat has had no turn, so it is nobody yet).
      await page.evaluate((chat) => {
        const state = window.__store!.getState()
        for (const [worktree, tabs] of Object.entries(state.unifiedTabsByWorktree)) {
          const tab = tabs.find((entry) => entry.entityId === chat)
          if (tab) {
            state.setActiveWorktree(worktree)
            state.activateTab(tab.id, { worktreeId: worktree })
          }
        }
      }, atlasSide)
      await expect.poll(() => activeTab(page)).toBe(`agent-session:${atlasSide}`)
      const composer = page.locator('[data-native-chat-prompt-editor]:visible')
      await composer.click()
      await page.keyboard.type('stream-load the side plan')
      await page.keyboard.press('Enter')
      // Sent: the composer is cleared and the message is in the chat's transcript.
      await expect(composer).not.toContainText('stream-load the side plan', { timeout: 20_000 })
      await expect
        .poll(() => page.getByText('stream-load the side plan').count(), { timeout: 20_000 })
        .toBeGreaterThan(0)
      await page.evaluate((id) => window.__store!.getState().setActiveWorktree(id), worktreeId)

      await openHotelFromMenu(page)
      const hotel = page.locator(HOTEL)
      const diagnostics = async (): Promise<void> => {
        const info = await page.evaluate(() => {
          const state = window.__store!.getState()
          return {
            tabs: Object.entries(state.unifiedTabsByWorktree).map(([id, tabs]) => [
              id,
              tabs.map((tab) => `${tab.contentType}:${tab.entityId}`)
            ]),
            statuses: [...state.agentStatusByPaneKey.keys()],
            hotelText: document.querySelector('[data-hotel-root]')?.textContent?.slice(0, 600)
          }
        })
        await testInfo.attach('hotel-chat-diagnostics.json', {
          body: JSON.stringify(info, null, 2),
          contentType: 'application/json'
        })
      }
      try {
        await expect
          .poll(
            async () => {
              const choices = await hotelMenuChoices(page, 'Bot')
              return ['Atlas', 'Borealis'].map(
                (bot) => choices.filter((choice) => choice.includes(bot)).length
              )
            },
            { timeout: 60_000 }
          )
          .toEqual([1, 1])
      } catch (error) {
        await diagnostics()
        throw error
      }
      const total = await residentCount(page)
      const matchCount = hotel.locator('[data-hotel-match-count]')
      // Each chat is its own resident; filtering dims the rest without removing anyone. Borealis,
      // with only its Home Chat, is the control: one bot filter, one resident.
      await openHotelMenu(page, 'Bot')
      await shot('chats-05-open-bot-menu.png')
      await closeHotelMenu(page)
      expect(await pickHotelMenu(page, 'Bot', 'Borealis')).toBe(true)
      await expect(matchCount).toHaveText('Matches: 1')
      expect(await residentCount(page)).toBe(total)
      expect(await pickHotelMenu(page, 'Bot', 'Atlas')).toBe(true)
      await expect(matchCount).toHaveText('Matches: 2', { timeout: 30_000 })
      expect(await residentCount(page)).toBe(total)
      const search = page.getByRole('searchbox', { name: 'Find a resident' })
      const card = hotel.locator('[data-hotel-card]')
      /** Under the Atlas filter, step through its residents to the one for `chat`. */
      const selectAtlasChat = async (chat: string): Promise<void> => {
        expect(await pickHotelMenu(page, 'Bot', 'Atlas')).toBe(true)
        await expect(matchCount).toHaveText('Matches: 2')
        const seen: string[] = []
        for (let step = 0; step < 2; step += 1) {
          await search.press('Enter')
          await expect(card).toBeVisible()
          seen.push(await cardChat(page))
          if (seen.at(-1) === chat) {
            return
          }
        }
        throw new Error(`no Atlas resident for chat ${chat}; saw ${seen.join(', ')}`)
      }
      // Two distinct residents, one per chat.
      const atlasResidents = new Set<string>()
      for (let step = 0; step < 2; step += 1) {
        await search.press('Enter')
        await expect(card).toBeVisible()
        atlasResidents.add(await cardChat(page))
      }
      expect([...atlasResidents].sort()).toEqual([atlasHome, atlasSide].sort())
      await shot('chats-01-bot-filter.png')

      // Opening each goes to that very chat, and no tab or session is made.
      const hotelWorkspace = worktreeId
      const census = await tabCensus(page)
      const backToHotel = async (): Promise<void> => {
        await page.evaluate(
          (id) => window.__store!.getState().setActiveWorktree(id),
          hotelWorkspace
        )
        await openHotelFromMenu(page)
      }
      for (const chat of [atlasSide, atlasHome]) {
        await selectAtlasChat(chat)
        await card.getByRole('button', { name: 'Open conversation' }).click()
        await expect.poll(() => activeTab(page)).toBe(`agent-session:${chat}`)
        await expectChatShown(page, chat)
        expect(await tabCensus(page)).toEqual(census)
        await backToHotel()
        expect(await tabCensus(page)).toEqual(census)
      }
      // Both chats are still there, each its own resident, the side chat working.
      await selectAtlasChat(atlasSide)
      await expect(card).toContainText('Working', { timeout: 30_000 })
      await shot('chats-04-one-bot-two-chats.png')
      await card.getByRole('button', { name: 'Close details' }).click()
      await pickHotelMenu(page, 'Bot', '')
      // Bot homes are folder workspaces, listed as bots: one "Bots" zone, never a project per bot.
      const projectChoices = await hotelMenuChoices(page, 'Project')
      expect(projectChoices.filter((choice) => choice.includes('Bots'))).toHaveLength(1)
      expect(projectChoices.filter((choice) => /Atlas|Borealis/.test(choice))).toHaveLength(0)
      expect(await pickHotelMenu(page, 'Project', 'Bots')).toBe(true)
      await expect(matchCount).toHaveText('Matches: 3')
      await pickHotelMenu(page, 'Project', '')

      // Open conversation goes to the structured chat that exists; no tab is created.
      await search.fill('stream-load the parser plan')
      try {
        await expect(matchCount).toHaveText('Matches: 1', { timeout: 20_000 })
      } catch (error) {
        await diagnostics()
        throw error
      }
      await search.press('Enter')
      await expect(card).toContainText('Working')
      await shot('chats-02-structured-chat-card.png')
      const before = await tabCensus(page)
      await card.getByRole('button', { name: 'Open conversation' }).click()
      await expect.poll(() => getActiveTabType(page)).toBe('agent-session')
      const active = await page.evaluate(() => {
        const state = window.__store!.getState()
        const worktree = state.activeWorktreeId!
        const groups = state.groupsByWorktree?.[worktree] ?? []
        const tabs = state.unifiedTabsByWorktree[worktree] ?? []
        const activeIds = groups.map((group) => group.activeTabId)
        return tabs.filter((tab) => activeIds.includes(tab.id)).map((tab) => tab.entityId)
      })
      expect(active.some((entity) => entity.includes(sessionId))).toBe(true)
      expect(await tabCensus(page)).toEqual(before)
      // The chat's own transcript is what shows.
      await expectChatShown(page, sessionId)
      await expect(
        page
          .locator('[data-native-chat-root="true"]:visible')
          .getByText('stream-load the parser plan')
          .first()
      ).toBeVisible({ timeout: 20_000 })
      await shot('chats-03-opened-existing-chat.png')
    } finally {
      await stopCapture()
    }
  })
})
