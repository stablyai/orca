import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  expect,
  type ElectronApplication,
  type Page,
  type TestInfo
} from '@stablyai/playwright-test'
import { createRestartSession } from '../../desktop/electron-fixtures/orca-restart'
import { waitForSessionReady } from '../../desktop/renderer-probes/store'
import { cleanupTestRepository } from '../../global-teardown'
import { createSeededTestRepo } from '../../workspaces/repository-fixtures/seeded-test-repo'
import { dismissSetupScriptPrompts } from '../../workspaces/sidebar/sidebar-setup-prompt'
import { quitAppPreservingWindowList } from './multi-window-golden-assertions'
import {
  assertTabLiveAndEcho,
  attachGitRepo,
  claimNewWindow,
  closeWindowByKey,
  waitForTabWindowPage
} from './multi-window-golden-steps'
import { assertRestoredTerminal } from './multi-window-golden-terminal-probes'
import {
  assertBotJourneyInvariants,
  assertHomeChatRefusesTabPopout,
  assertNoMoveBackToast,
  verifyCliBotChatsOpenFocusRouting,
  waitForBotWindowPage,
  waitForSideChatReturnedBehindHome
} from './multi-window-bot-golden-assertions'
import {
  activateBotHomeChatTab,
  installClaudeStubForGolden,
  seedBotWithChatsAndWorker
} from './multi-window-bot-golden-setup'
import { installBotJourneyMainSpies } from './multi-window-bot-golden-spies'
import { triggerOffscreenBotChatNotification } from './multi-window-bot-golden-notifications'

/** End-to-end 8-step golden journey for multi-window bot pop-out (B6). */
export async function runMultiWindowBotPopoutJourney(testInfo: TestInfo): Promise<void> {
  const repoPath = createSeededTestRepo({ publishPath: false })
  const stubRoot = mkdtempSync(path.join(os.tmpdir(), 'orca-mw-bot-golden-'))
  const stub = installClaudeStubForGolden(stubRoot)
  const stubEnv = { PATH: `${stub.binDir}${path.delimiter}${process.env.PATH ?? ''}` }
  const session = createRestartSession(testInfo)
  let currentApp: ElectronApplication | undefined

  try {
    const firstLaunch = await session.launch({
      extraEnv: stubEnv,
      beforeFirstWindow: async (app) => {
        await installBotJourneyMainSpies(app)
      }
    })
    currentApp = firstLaunch.app
    const mainPage = firstLaunch.page
    await waitForSessionReady(mainPage)
    await dismissSetupScriptPrompts(mainPage)
    await installBotJourneyMainSpies(currentApp)

    await mainPage.evaluate(async (wrapperPath) => {
      await window.__store!.getState().updateSettings({
        nativeChatProviders: { claude: true, codex: true },
        defaultTuiAgent: 'claude',
        claudeCodeThemeSyncOffer: 'settled',
        agentCmdOverrides: { claude: wrapperPath }
      })
    }, stub.wrapperPath)

    const repo = await attachGitRepo(mainPage, repoPath, 1)
    const mainWt = repo.primaryWorktreeId
    const seeded = await seedBotWithChatsAndWorker(mainPage, repo.repoId, mainWt)
    const baseCheck = {
      botId: seeded.botId,
      botHomeKey: seeded.botHomeKey,
      workerId: seeded.workerId,
      mainWorktreeId: mainWt
    }

    const expectConversationText = (page: Page, text: string, timeout = 25_000) =>
      expect(
        page.getByRole('region', { name: 'Conversation' }).getByText(text).first()
      ).toBeVisible({ timeout })
    const checkStep = (
      stepLabel: string,
      expectedWindowCount: number,
      expectedBotHomeOwner: string,
      expectedSideTabWindowKey: string | null,
      page: Page = mainPage
    ) =>
      assertBotJourneyInvariants({
        ...baseCheck,
        app: currentApp!,
        mainPage: page,
        expectedWindowCount,
        expectedBotHomeOwner,
        expectedWorkerOwner: expectedBotHomeOwner,
        expectedSideTabWindowKey,
        ...(expectedSideTabWindowKey ? { sideUnifiedTabId: seeded.sideUnifiedTabId } : {}),
        stepLabel
      })

    await checkStep('0. initial single window before bot pop-out', 1, 'main', null)

    // 1. Pop out the bot (which has a running worker) into its own bot window.
    const botWindowKey = await claimNewWindow(mainPage, {
      kind: 'bot',
      hostId: 'local',
      homeWorkspaceKey: seeded.botHomeKey,
      botId: seeded.botId
    })
    const botPage = await waitForBotWindowPage(currentApp, botWindowKey, seeded.botId)
    await checkStep('1. after popping out bot with running worker', 2, botWindowKey, null)

    // 2. Send a message in Home Chat inside the bot window and confirm the reply renders there.
    await activateBotHomeChatTab(botPage, seeded.botHomeKey, seeded.homeUnifiedTabId)
    const botHomeChat = botPage.locator('[data-native-chat-root="true"]:visible').first()
    await expect(botHomeChat).toBeVisible({ timeout: 30_000 })
    const repliesBefore = await botHomeChat.getByText('Stub reply.').count()
    const homePromptMarker = 'bot-window-home-ping-1'
    await botHomeChat.getByRole('textbox').click()
    await botPage.keyboard.type(homePromptMarker)
    await botHomeChat.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(botHomeChat.getByText(homePromptMarker)).toBeVisible({ timeout: 20_000 })
    await expect
      .poll(() => botHomeChat.getByText('Stub reply.').count(), {
        timeout: 30_000,
        message: 'Home Chat reply did not render in bot window'
      })
      .toBeGreaterThan(repliesBefore)

    await checkStep('2. after Home Chat reply in bot window', 2, botWindowKey, null)

    // 3. Open the worker inside the bot window and verify the running terminal is live (same PTY & PID).
    const unfoldHome = botPage.getByRole('button', { name: /Unfold Home Chat/i }).first()
    if (await unfoldHome.isVisible().catch(() => false)) {
      await unfoldHome.click()
    }
    const workerRow = botPage
      .locator('[data-bot-window-sidebar] [data-worktree-card-surface="true"]')
      .filter({ hasText: seeded.workerName })
      .first()
    await expect(workerRow).toBeVisible({ timeout: 20_000 })
    await workerRow.click()
    await expect
      .poll(() => botPage.evaluate(() => window.__store?.getState().activeWorktreeId ?? null), {
        timeout: 20_000,
        message: 'Bot window did not switch to worker workspace'
      })
      .toBe(seeded.workerId)

    await assertTabLiveAndEcho({
      page: botPage,
      worktreeId: seeded.workerId,
      terminalTabId: seeded.workerTerminal.tabId,
      expectedPtyId: seeded.workerTerminal.ptyId,
      expectedPid: seeded.workerShellPid,
      pidTag: 'MW_BOT_WORKER_IN_BOTWIN',
      echoPrefix: 'mw-bot-w1',
      echoSuffix: '-ok',
      expectedMarkers: ['mw-bot-w0-ok', 'mw-bot-w1-ok'],
      label: 'worker terminal opened inside bot window'
    })
    // Real bot notification while popped out (bot views worker, main views mainWt): exactly 1 from botWindowKey.
    await triggerOffscreenBotChatNotification({
      app: currentApp,
      rpcPage: botPage,
      sessionId: seeded.homeSessionId,
      expectedOwnerWindowKey: botWindowKey,
      promptText: 'bot-popout-offscreen-notify-1',
      stepLabel: '3. off-screen Home Chat notification while popped out'
    })
    await checkStep('3. after opening worker inside bot window', 2, botWindowKey, null)

    // 4. Pop the side chat out as a tab window (and verify Home Chat refuses tab pop-out, B7).
    await assertHomeChatRefusesTabPopout(botPage, seeded.botHomeKey, seeded.homeUnifiedTabId)

    const sideTabWindowKey = await claimNewWindow(botPage, {
      kind: 'tab',
      hostId: 'local',
      workspaceKey: seeded.botHomeKey,
      tabId: seeded.sideUnifiedTabId
    })
    const sideTabPage = await waitForTabWindowPage(currentApp, sideTabWindowKey)
    await expectConversationText(sideTabPage, seeded.sidePromptMarker, 25_000)
    await checkStep(
      '4. after popping side chat out as tab window',
      3,
      botWindowKey,
      sideTabWindowKey
    )

    // 5. Run `orca bot chats open --focus` from a terminal in main for Home Chat and for the popped-out side chat.
    await verifyCliBotChatsOpenFocusRouting({
      app: currentApp,
      mainPage,
      botPage,
      mainPtyId: seeded.mainTerminal.ptyId,
      mainWorktreeId: mainWt,
      userDataDir: session.userDataDir,
      botName: seeded.botName,
      botHomeKey: seeded.botHomeKey,
      botWindowKey,
      sideTabWindowKey,
      homeSessionId: seeded.homeSessionId,
      sideSessionId: seeded.sideSessionId
    })

    await checkStep('5. after CLI bot chats open --focus', 3, botWindowKey, sideTabWindowKey)

    // 6. Move the bot back to main while the side chat tab window is still open (silent, no toast).
    await botPage.locator('[data-bot-window-actions]').click()
    await botPage.getByRole('menuitem', { name: /Move Back to Main Window/i }).click()
    await checkStep('6. after moving bot back to main', 2, 'main', sideTabWindowKey)
    await assertNoMoveBackToast(mainPage)
    await expectConversationText(sideTabPage, seeded.sidePromptMarker, 15_000)

    // Real bot notification after move-back (main views mainWt, sideTabPage stays open): exactly 1 from main.
    await mainPage.evaluate((wt) => window.__store!.getState().setActiveWorktree(wt), mainWt)
    await triggerOffscreenBotChatNotification({
      app: currentApp,
      rpcPage: mainPage,
      sessionId: seeded.homeSessionId,
      expectedOwnerWindowKey: 'main',
      promptText: 'bot-moveback-offscreen-notify-2',
      stepLabel: '6. off-screen Home Chat notification after move back to main'
    })

    // 7. Close the tab window: side chat returns to main's bot home strip behind pinned Home Chat.
    await closeWindowByKey(currentApp, sideTabWindowKey)
    await checkStep('7. after closing side chat tab window back to main', 1, 'main', null)
    await waitForSideChatReturnedBehindHome(
      mainPage,
      seeded.botHomeKey,
      seeded.homeUnifiedTabId,
      seeded.sideUnifiedTabId
    )

    // 8. Pop out the bot and side chat tab again, quit cleanly, relaunch, and verify restore.
    const restoreBotWindowKey = await claimNewWindow(mainPage, {
      kind: 'bot',
      hostId: 'local',
      homeWorkspaceKey: seeded.botHomeKey,
      botId: seeded.botId
    })
    const preQuitBotPage = await waitForBotWindowPage(currentApp, restoreBotWindowKey, seeded.botId)
    const restoreSideTabWindowKey = await claimNewWindow(preQuitBotPage, {
      kind: 'tab',
      hostId: 'local',
      workspaceKey: seeded.botHomeKey,
      tabId: seeded.sideUnifiedTabId
    })
    await waitForTabWindowPage(currentApp, restoreSideTabWindowKey)

    await quitAppPreservingWindowList(currentApp)
    await session.close(currentApp)
    currentApp = undefined

    const secondLaunch = await session.launch({
      extraEnv: stubEnv,
      beforeFirstWindow: async (app) => {
        await installBotJourneyMainSpies(app)
      }
    })
    currentApp = secondLaunch.app
    const restoredMainPage = secondLaunch.page
    await waitForSessionReady(restoredMainPage)
    await installBotJourneyMainSpies(currentApp)

    const restoredBotPage = await waitForBotWindowPage(
      currentApp,
      restoreBotWindowKey,
      seeded.botId,
      45_000
    )
    const restoredTabPage = await waitForTabWindowPage(currentApp, restoreSideTabWindowKey, 45_000)

    await checkStep(
      '8. after quit, relaunch, and restore of bot + side chat tab windows',
      3,
      restoreBotWindowKey,
      restoreSideTabWindowKey,
      restoredMainPage
    )

    await activateBotHomeChatTab(restoredBotPage, seeded.botHomeKey, seeded.homeUnifiedTabId)
    await expectConversationText(restoredBotPage, homePromptMarker, 30_000)
    await expectConversationText(restoredTabPage, seeded.sidePromptMarker, 30_000)
    await assertRestoredTerminal(
      restoredBotPage,
      seeded.workerId,
      seeded.workerTerminal.tabId,
      'mw-bot-w1-ok'
    )
  } finally {
    await session.dispose(currentApp)
    rmSync(stubRoot, { recursive: true, force: true })
    cleanupTestRepository(repoPath)
  }
}
