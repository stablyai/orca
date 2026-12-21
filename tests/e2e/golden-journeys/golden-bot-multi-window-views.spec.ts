import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, type ElectronApplication, type Page } from '@stablyai/playwright-test'
import { folderWorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import { test } from '../desktop/electron-fixtures/orca-app'
import { createRestartSession } from '../desktop/electron-fixtures/orca-restart'
import { waitForSessionReady } from '../desktop/renderer-probes/store'
import { dismissSetupScriptPrompts } from '../workspaces/sidebar/sidebar-setup-prompt'
import {
  findPageByWindowKey,
  quitAppPreservingWindowList
} from './multi-window/multi-window-golden-assertions'
import { closeWindowByKey } from './multi-window/multi-window-golden-steps'
import {
  activateBotHomeChatTab,
  installClaudeStubForGolden
} from './multi-window/multi-window-bot-golden-setup'

function countMatchedToolRuns(filePath: string, command: string, expectedOutput: string): number {
  try {
    let count = 0
    for (const line of readFileSync(filePath, 'utf-8').split('\n')) {
      if (!line.trim()) {
        continue
      }
      const parsed: unknown = JSON.parse(line)
      if (
        parsed &&
        typeof parsed === 'object' &&
        'ran' in parsed &&
        'output' in parsed &&
        parsed.ran === command &&
        typeof parsed.output === 'string' &&
        parsed.output.includes(expectedOutput)
      ) {
        count += 1
      }
    }
    return count
  } catch {
    return 0
  }
}

async function readConversationScroll(page: Page): Promise<{
  readonly found: boolean
  readonly scrollable: boolean
  readonly scrollTop: number
}> {
  return page.evaluate(() => {
    const region = document.querySelector('[role="region"][aria-label="Conversation"]')
    const scroller = region?.closest('[data-native-chat-scroll]') ?? region?.parentElement
    if (!scroller) {
      return { found: false, scrollable: false, scrollTop: -1 }
    }
    return {
      found: true,
      scrollable: scroller.scrollHeight > scroller.clientHeight + 50,
      scrollTop: scroller.scrollTop
    }
  })
}

async function createSeededBot(
  page: Page,
  name: string
): Promise<{
  readonly id: string
  readonly name: string
  readonly homeKey: string
  readonly homeSessionId: string
}> {
  const created = await page.evaluate(async (botName) => {
    const response = await window.api.runtime.call({
      method: 'bots.create',
      params: { name: botName, agent: 'claude' }
    })
    const raw =
      response && typeof response === 'object' && 'result' in response ? response.result : null
    const rawBot = raw && typeof raw === 'object' && 'bot' in raw ? raw.bot : null
    if (
      !rawBot ||
      typeof rawBot !== 'object' ||
      !('id' in rawBot) ||
      !('name' in rawBot) ||
      !('folderWorkspaceId' in rawBot) ||
      typeof rawBot.id !== 'string' ||
      typeof rawBot.name !== 'string' ||
      typeof rawBot.folderWorkspaceId !== 'string'
    ) {
      throw new Error(`bots.create failed: ${JSON.stringify(response)}`)
    }
    return { id: rawBot.id, name: rawBot.name, folderWorkspaceId: rawBot.folderWorkspaceId }
  }, name)

  const homeKey = folderWorkspaceKey(created.folderWorkspaceId)
  let homeSessionId = ''
  await expect
    .poll(
      async () => {
        homeSessionId = await page.evaluate(async (id) => {
          const response = await window.api.runtime.call({ method: 'bots.list' })
          const raw =
            response && typeof response === 'object' && 'result' in response
              ? response.result
              : null
          const bots =
            raw && typeof raw === 'object' && 'bots' in raw && Array.isArray(raw.bots)
              ? raw.bots
              : []
          const matched = bots.find(
            (entry): entry is { id: string; chatSessionId?: string | null } =>
              Boolean(entry && typeof entry === 'object' && 'id' in entry && entry.id === id)
          )
          return typeof matched?.chatSessionId === 'string' ? matched.chatSessionId : ''
        }, created.id)
        return homeSessionId
      },
      { timeout: 30_000, message: `Home Chat session never populated for ${name}` }
    )
    .not.toBe('')

  return { id: created.id, name: created.name, homeKey, homeSessionId }
}

test('@golden multi-window bot-view journey: same bot open in multiple windows with independent views and live shared streaming', async (// oxlint-disable-next-line no-empty-pattern -- manages its own restart session
{}, testInfo) => {
  // Multi-window restart journey launches Electron twice and streams two Claude stub turns.
  test.setTimeout(240_000)

  const screenshotDir = process.env.ORCA_BOT_VIEW_SCREENSHOT_DIR
  const stubRoot = mkdtempSync(path.join(os.tmpdir(), 'orca-bot-view-golden-'))
  const stub = installClaudeStubForGolden(stubRoot)
  const stubEnv = { PATH: `${stub.binDir}${path.delimiter}${process.env.PATH ?? ''}` }
  const session = createRestartSession(testInfo)
  let currentApp: ElectronApplication | undefined

  try {
    try {
      const firstLaunch = await session.launch({ extraEnv: stubEnv })
      currentApp = firstLaunch.app
      const mainPage = firstLaunch.page
      await waitForSessionReady(mainPage)
      await dismissSetupScriptPrompts(mainPage)

      await mainPage.evaluate(async (wrapperPath) => {
        await window.__store!.getState().updateSettings({
          uiLanguage: 'en',
          machineName: 'Demo Mac',
          nativeChatProviders: { claude: true, codex: true },
          defaultTuiAgent: 'claude',
          claudeCodeThemeSyncOffer: 'settled',
          agentCmdOverrides: { claude: wrapperPath }
        })
      }, stub.wrapperPath)

      const botA = await createSeededBot(mainPage, 'Alpha Bot')
      const botB = await createSeededBot(mainPage, 'Beta Bot')

      // Start a side chat on Alpha Bot.
      await mainPage.evaluate(async (botId) => {
        const response = await window.api.runtime.call({
          method: 'bots.session.start',
          params: { botId, agent: 'claude' }
        })
        const raw =
          response && typeof response === 'object' && 'result' in response ? response.result : null
        if (
          !raw ||
          typeof raw !== 'object' ||
          !('sessionId' in raw) ||
          typeof raw.sessionId !== 'string'
        ) {
          throw new Error(`bots.session.start failed: ${JSON.stringify(response)}`)
        }
        return raw.sessionId
      }, botA.id)

      let homeTabId = ''
      await expect
        .poll(
          async () => {
            homeTabId = await mainPage.evaluate(
              ({ key, sid }) => {
                const tabs = window.__store?.getState().unifiedTabsByWorktree[key] ?? []
                return (
                  tabs.find(
                    (entry) => entry.contentType === 'agent-session' && entry.entityId === sid
                  )?.id ?? ''
                )
              },
              { key: botA.homeKey, sid: botA.homeSessionId }
            )
            return homeTabId
          },
          { timeout: 25_000 }
        )
        .not.toBe('')
      await activateBotHomeChatTab(mainPage, botA.homeKey, homeTabId)

      const mainChatRoot = mainPage.locator('[data-native-chat-root="true"]:visible').first()
      await expect(mainChatRoot).toBeVisible({ timeout: 25_000 })

      // 1. Right-click Alpha Bot in Main sidebar: both Open Bot in New Window and Move Bot to New Window appear.
      const alphaRow = mainPage.getByText('Alpha Bot', { exact: true }).first()
      await expect(alphaRow).toBeVisible({ timeout: 15_000 })
      await alphaRow.click({ button: 'right' })
      const openBotMenuItem = mainPage.getByRole('menuitem', { name: 'Open Bot in New Window' })
      const moveBotMenuItem = mainPage.getByRole('menuitem', { name: 'Move Bot to New Window' })
      await expect(openBotMenuItem).toBeVisible({ timeout: 10_000 })
      await expect(moveBotMenuItem).toBeVisible({ timeout: 10_000 })
      await expect
        .poll(
          () =>
            openBotMenuItem.evaluate((el) => {
              const menu = el.closest('[role="menu"]')
              return menu ? Number.parseFloat(getComputedStyle(menu).opacity) : 1
            }),
          { timeout: 5_000 }
        )
        .toBeGreaterThanOrEqual(0.99)

      if (screenshotDir) {
        await mainPage.screenshot({
          path: path.join(screenshotDir, '01-main-bot-context-menu.png')
        })
      }

      // 2. Click "Open Bot in New Window" -> independent bot-view window opens without marking Alpha Bot "In another window".
      const windowsBefore = currentApp.windows().length
      await openBotMenuItem.click()
      await expect
        .poll(() => currentApp!.windows().length, { timeout: 20_000 })
        .toBe(windowsBefore + 1)

      let botViewWindowKey = ''
      await expect
        .poll(
          async () => {
            for (const win of currentApp!.windows()) {
              const info = await win
                .evaluate(() => ({
                  key: window.api?.ownership?.windowKey ?? '',
                  kind: window.api?.ownership?.windowKind ?? ''
                }))
                .catch(() => null)
              if (info?.kind === 'bot-view' && info.key) {
                botViewWindowKey = info.key
                return info.key
              }
            }
            return ''
          },
          { timeout: 20_000 }
        )
        .not.toBe('')

      const botViewPage = await findPageByWindowKey(currentApp, botViewWindowKey)
      await botViewPage.waitForLoadState('domcontentloaded')
      await waitForSessionReady(botViewPage)

      // Main keeps Alpha Bot with zero "In another window" markers; bot-view has no move-back button.
      await expect(mainPage.locator('.window-marker-row')).toHaveCount(0)
      await expect(botViewPage.getByTestId('titlebar-move-back')).toHaveCount(0)
      await expect(
        mainPage.evaluate(() => window.__store?.getState().activeWorktreeId ?? null)
      ).resolves.toBe(botA.homeKey)

      // bot-view shows the FULL Bots sidebar (Alpha Bot + Beta Bot) and Alpha Bot's Home Chat.
      await expect(botViewPage.getByText('Alpha Bot', { exact: true }).first()).toBeVisible({
        timeout: 20_000
      })
      await expect(botViewPage.getByText('Beta Bot').first()).toBeVisible({
        timeout: 20_000
      })
      const botViewChatRoot = botViewPage.locator('[data-native-chat-root="true"]:visible').first()
      await expect(botViewChatRoot).toBeVisible({ timeout: 25_000 })

      // 3. Send a tool-invoking long-reply turn from Main while both windows display Home Chat:
      //    BOTH windows stream the reply live, and the tool command executes EXACTLY ONCE.
      const mainTurnsBefore = await mainChatRoot.getByText('what changed').count()
      const botViewTurnsBefore = await botViewChatRoot.getByText('what changed').count()
      const toolCommand = 'echo shared-home-tool-once'
      const livePrompt = `run: ${toolCommand}\nlong-reply shared-home-live-stream-ping-1`
      await mainChatRoot.getByRole('textbox').click()
      await mainPage.keyboard.insertText(livePrompt)
      await mainChatRoot.getByRole('button', { name: 'Send', exact: true }).click()

      await expect(mainChatRoot.getByText('shared-home-live-stream-ping-1')).toBeVisible({
        timeout: 20_000
      })
      await expect(botViewChatRoot.getByText('shared-home-live-stream-ping-1')).toBeVisible({
        timeout: 20_000
      })
      await expect
        .poll(() => mainChatRoot.getByText('what changed').count(), { timeout: 30_000 })
        .toBe(mainTurnsBefore + 1)
      await expect
        .poll(() => botViewChatRoot.getByText('what changed').count(), { timeout: 30_000 })
        .toBe(botViewTurnsBefore + 1)

      // Prove no duplicate tool call or duplicate agent run happened across the two viewing windows.
      expect(countMatchedToolRuns(stub.launchLogPath, toolCommand, 'shared-home-tool-once')).toBe(1)

      if (screenshotDir) {
        await mainPage.screenshot({ path: path.join(screenshotDir, '02-main-home-streaming.png') })
        await botViewPage.screenshot({
          path: path.join(screenshotDir, '03-bot-view-same-home-streaming.png')
        })
      }

      // 4. Independent scroll: verify both windows are scrollable, scroll bot-view to top while
      //    Main stays scrolled down, and verify an incoming turn keeps both positions decoupled.
      await expect
        .poll(
          async () => {
            const mainScroll = await readConversationScroll(mainPage)
            const botViewScroll = await readConversationScroll(botViewPage)
            return mainScroll.scrollable && botViewScroll.scrollable && mainScroll.scrollTop > 0
          },
          { timeout: 15_000 }
        )
        .toBe(true)

      const mainScrollBefore = await readConversationScroll(mainPage)
      await botViewPage.evaluate(() => {
        const region = document.querySelector('[role="region"][aria-label="Conversation"]')
        const scroller = region?.closest('[data-native-chat-scroll]') ?? region?.parentElement
        if (!scroller) {
          throw new Error('Missing bot-view conversation scroller')
        }
        scroller.scrollTop = 0
        scroller.dispatchEvent(new Event('scroll'))
      })
      const botViewAtTop = await readConversationScroll(botViewPage)
      const mainAfterBotViewScroll = await readConversationScroll(mainPage)
      expect(botViewAtTop.found).toBe(true)
      expect(botViewAtTop.scrollable).toBe(true)
      expect(botViewAtTop.scrollTop).toBe(0)
      expect(mainAfterBotViewScroll.scrollTop).toBeGreaterThan(0)
      expect(Math.abs(mainAfterBotViewScroll.scrollTop - mainScrollBefore.scrollTop)).toBeLessThan(
        20
      )

      const scrollTurnMarker = 'independent-scroll-keep-top-turn'
      await mainChatRoot.getByRole('textbox').click()
      await mainPage.keyboard.insertText(scrollTurnMarker)
      await mainChatRoot.getByRole('button', { name: 'Send', exact: true }).click()
      await expect(mainChatRoot.getByText(scrollTurnMarker)).toBeVisible({ timeout: 20_000 })
      await expect(botViewChatRoot.getByText(scrollTurnMarker)).toBeAttached({ timeout: 20_000 })
      const botViewAfterIncoming = await readConversationScroll(botViewPage)
      const mainAfterIncoming = await readConversationScroll(mainPage)
      expect(botViewAfterIncoming.scrollTop).toBe(0)
      expect(mainAfterIncoming.scrollTop).toBeGreaterThan(0)

      // 5. Independent side chat in bot-view via REAL sidebar click -> Main stays on Home Chat!
      const sideChatRow = botViewPage.getByRole('button', { name: /Claude Chat/i }).first()
      await expect(sideChatRow).toBeVisible({ timeout: 20_000 })
      await sideChatRow.click()

      await expect(botViewChatRoot.getByText('shared-home-live-stream-ping-1')).toHaveCount(0, {
        timeout: 15_000
      })
      const sidePrompt = 'independent-side-chat-ping-2'
      const sideRepliesBefore = await botViewChatRoot.getByText('Stub reply.').count()
      await botViewChatRoot.getByRole('textbox').click()
      await botViewPage.keyboard.insertText(sidePrompt)
      await botViewChatRoot.getByRole('button', { name: 'Send', exact: true }).click()
      await expect(botViewChatRoot.getByText(sidePrompt)).toBeVisible({ timeout: 20_000 })
      await expect
        .poll(() => botViewChatRoot.getByText('Stub reply.').count(), { timeout: 30_000 })
        .toBeGreaterThan(sideRepliesBefore)

      // Main MUST still show Alpha Bot's Home Chat untouched.
      await expect(mainChatRoot.getByText('shared-home-live-stream-ping-1')).toBeVisible()
      await expect(mainChatRoot.getByText(sidePrompt)).toHaveCount(0)

      // 5b. Independent pane layout: split right in bot-view -> 2 rendered panes in bot-view, 1 in Main.
      const splitRightBtn = botViewPage.getByRole('button', { name: 'Split Right' }).first()
      await expect(splitRightBtn).toBeVisible({ timeout: 10_000 })
      await splitRightBtn.click()
      await expect(
        botViewPage.locator(`[data-tab-group-body-id][data-worktree-id="${botA.homeKey}"]:visible`)
      ).toHaveCount(2, { timeout: 10_000 })
      await expect(
        mainPage.locator(`[data-tab-group-body-id][data-worktree-id="${botA.homeKey}"]:visible`)
      ).toHaveCount(1)

      if (screenshotDir) {
        await botViewPage.screenshot({
          path: path.join(screenshotDir, '04-bot-view-independent-side-chat-and-split.png')
        })
      }

      // 6. Switch bot-view to Beta Bot -> rendered panes show Beta Bot in bot-view while Main keeps Alpha Bot!
      await botViewPage.getByText('Beta Bot').first().click()
      await expect(
        botViewPage.locator(`[data-tab-group-body-id][data-worktree-id="${botB.homeKey}"]:visible`)
      ).toHaveCount(1, { timeout: 20_000 })
      await expect(
        botViewPage.locator(`[data-tab-group-body-id][data-worktree-id="${botA.homeKey}"]:visible`)
      ).toHaveCount(0)
      await expect(
        mainPage.locator(`[data-tab-group-body-id][data-worktree-id="${botA.homeKey}"]:visible`)
      ).toHaveCount(1)
      await expect
        .poll(
          () =>
            botViewPage.evaluate(async () => {
              const state = await window.api?.ownership?.getBotViewState?.()
              return state?.activeBot?.botId ?? null
            }),
          { timeout: 10_000 }
        )
        .toBe(botB.id)

      if (screenshotDir) {
        await botViewPage.screenshot({
          path: path.join(screenshotDir, '05-bot-view-switched-to-beta-bot.png')
        })
      }

      // 7. Quit & restore: bot-view restores with Beta Bot rendered while Main stays on Alpha Bot.
      await quitAppPreservingWindowList(currentApp)
      currentApp = undefined

      const secondLaunch = await session.launch({ extraEnv: stubEnv })
      currentApp = secondLaunch.app
      const restoredMain = secondLaunch.page
      await waitForSessionReady(restoredMain)
      const restoredBotView = await findPageByWindowKey(currentApp, botViewWindowKey)
      await restoredBotView.waitForLoadState('domcontentloaded')
      await waitForSessionReady(restoredBotView)
      await expect(
        restoredBotView.locator(
          `[data-tab-group-body-id][data-worktree-id="${botB.homeKey}"]:visible`
        )
      ).toHaveCount(1, { timeout: 25_000 })
      await expect(
        restoredMain.locator(`[data-tab-group-body-id][data-worktree-id="${botA.homeKey}"]:visible`)
      ).toHaveCount(1, { timeout: 25_000 })

      // 8. Close bot-view window -> Main remains intact with Alpha Bot's Home Chat and message history!
      await closeWindowByKey(currentApp, botViewWindowKey)
      await expect.poll(() => currentApp!.windows().length, { timeout: 15_000 }).toBe(1)
      await activateBotHomeChatTab(restoredMain, botA.homeKey, homeTabId)
      const restoredMainChat = restoredMain
        .locator('[data-native-chat-root="true"]:visible')
        .first()
      await expect(restoredMainChat.getByText('shared-home-live-stream-ping-1')).toBeVisible({
        timeout: 20_000
      })
    } finally {
      await session.dispose(currentApp)
    }
  } finally {
    rmSync(stubRoot, { recursive: true, force: true })
  }
})
