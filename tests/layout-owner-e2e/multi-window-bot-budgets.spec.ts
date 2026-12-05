import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import { folderWorkspaceKey } from '../../src/shared/workspace/identity/workspace-scope'
import { expect, test } from './helpers/orca-app'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
import { createRestartSession } from './helpers/orca-restart'
import { createSeededTestRepo } from './helpers/seeded-test-repo'
import { waitForSessionReady } from './helpers/store'
import {
  buildStormOutputCommand,
  startFrameMonitor,
  startMainEventLoopMonitor,
  stopFrameMonitor,
  stopMainEventLoopMonitor,
  type FrameMonitorSummary,
  type MainLagSummary,
  type TypingLatencySummary
} from './helpers/multi-window-latency-probe'
import { sampleProcessMemory, type MemorySnapshot } from './helpers/multi-window-memory-probe'
import {
  installClaudeStubBin,
  measureComposerTypingLatency
} from './helpers/multi-window-bot-composer-probe'
import {
  startBotWindowIsolationProbe,
  stopBotWindowIsolationProbe,
  type BotIsolationProbeResult
} from './helpers/multi-window-bot-isolation-probe'

// Multi-window bot pop-out B6 (§9.4) CI performance budgets (Linux Xvfb 60 Hz):
// - Bot window renderer footprint <= 200 MB on home with 3 open chats
// - Whole-app memory increment per bot window <= 360 MB CI guard (300 MB desktop target; Linux Xvfb runs --in-process-gpu --disable-gpu-compositing, adding +98-159 MB in Browser for the bot window's software compositor layers on top of the 161-172 MB bot renderer)
// - Bot window warm open median (3 samples) <= 2800 ms CI guard (1.0 s desktop target; Linux Xvfb software rendering adds ~500-900 ms over workspace windows due to sidebar + ProseMirror chat mount)
// - Pop-out and move-back of a bot with 10 workers: main lag p99 <= 85 ms CI guard (50 ms desktop target)
// - Zero per-bot host reads from main while the bot is popped out
// - Zero layout frames for bot home and zero transcript events reaching main while a chat streams
// - Composer typing input p95 <= 16 ms, drawn p95 <= 25 ms (60 Hz), and 0 long frames while main streams 1 MB/s

const BOT_RENDERER_FOOTPRINT_BUDGET_MB = 200
const BOT_APP_INCREMENT_CI_GUARD_MB = 360
const WARM_OPEN_CI_GUARD_MS = 2800
const TYPING_PARSED_P95_BUDGET_MS = 16
const TYPING_DRAWN_P95_60HZ_BUDGET_MS = 25
const MAIN_BOOT_LAG_P99_CI_GUARD_MS = 85
const LONG_FRAMES_BUDGET = 0

const WARM_REOPEN_SAMPLES = 3
const BOT_WORKER_COUNT = 10
const STREAM_BYTES_PER_SECOND = 1_000_000
const TYPING_KEY_COUNT = 60

type BotBudgetMeasurement = {
  readonly baselineMem: MemorySnapshot
  readonly twoWindowMem: MemorySnapshot
  readonly botRendererFootprintMb: number
  readonly botRendererPssMb: number
  readonly botRendererRssMb: number
  readonly botAppIncrementMb: number
  readonly botColdOpenMs: number
  readonly botWarmOpenSamplesMs: readonly number[]
  readonly botWarmOpenMedianMs: number
  readonly botBootLagSamples: readonly MainLagSummary[]
  readonly botBootLagP99MedianMs: number
  readonly botMoveBackLagSamples: readonly MainLagSummary[]
  readonly botMoveBackLagP99MedianMs: number
  readonly isolation: BotIsolationProbeResult
  readonly botFrames: FrameMonitorSummary
  readonly composerTyping: TypingLatencySummary
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : Math.round(((sorted[mid - 1]! + sorted[mid]!) / 2) * 10) / 10
}

async function pauseMeasurementWindow(ms: number): Promise<void> {
  // ast-grep-ignore: test-no-real-time-wait -- Bounded settle/measurement window for memory GC and streaming lag sampling.
  await new Promise((resolve) => setTimeout(resolve, ms))
}

function stopStormProcess(pidFile: string): void {
  try {
    const pid = Number(readFileSync(pidFile, 'utf8').trim())
    if (Number.isInteger(pid) && pid > 0) {
      try {
        process.kill(pid, 'SIGTERM')
      } catch {
        // Already exited.
      }
    }
  } catch {
    // PID file not written or already cleaned up.
  } finally {
    rmSync(pidFile, { force: true })
  }
}

async function findPageByWindowKey(app: ElectronApplication, windowKey: string): Promise<Page> {
  let matched: Page | null = null
  await expect
    .poll(
      async () => {
        for (const candidate of app.windows()) {
          if (candidate.isClosed()) {
            continue
          }
          const key = await candidate
            .evaluate(() => window.api?.ownership?.windowKey ?? 'main')
            .catch(() => null)
          if (key === windowKey) {
            matched = candidate
            return true
          }
        }
        return false
      },
      { timeout: 30_000, message: `Window "${windowKey}" did not appear` }
    )
    .toBe(true)
  return matched!
}

async function mountShellTerminal(page: Page, worktreeId: string): Promise<string> {
  await page.evaluate((id) => {
    const store = window.__store!.getState()
    store.setActiveView('terminal')
    store.setActiveWorktree(id)
  }, worktreeId)

  const tabId = await page.evaluate((id) => {
    const store = window.__store!.getState()
    const existing = store.tabsByWorktree[id] ?? []
    if (existing.length > 0) {
      store.setActiveTab(existing[0]!.id)
      return existing[0]!.id
    }
    const created = store.createTab(id, undefined, '/bin/sh')
    store.setActiveTab(created.id)
    return created.id
  }, worktreeId)

  let ptyId: string | null = null
  await expect
    .poll(
      async () => {
        ptyId = await page.evaluate((id) => {
          const manager = window.__paneManagers?.get(id)
          const pane = manager?.getActivePane?.() ?? manager?.getPanes?.()[0]
          return pane?.container?.dataset?.ptyId ?? null
        }, tabId)
        return ptyId
      },
      { timeout: 30_000, message: `Terminal tab "${tabId}" never bound a PTY` }
    )
    .not.toBeNull()
  return ptyId!
}

async function openBotPopoutAndMeasure(
  app: ElectronApplication,
  mainPage: Page,
  claimItem: {
    readonly kind: 'bot'
    readonly hostId: 'local'
    readonly homeWorkspaceKey: string
    readonly botId: string
  }
): Promise<{ windowKey: string; page: Page; openMs: number; bootMarks: Record<string, number> }> {
  const claimResult = await mainPage.evaluate(async (item) => {
    const response = await window.api.runtime.call({
      method: 'window.claim',
      params: { item, target: 'new-window', cause: 'user', select: true }
    })
    const raw =
      response && typeof response === 'object' && 'result' in response ? response.result : null
    if (
      raw &&
      typeof raw === 'object' &&
      'ok' in raw &&
      raw.ok === true &&
      'windowKey' in raw &&
      typeof raw.windowKey === 'string'
    ) {
      return { ok: true as const, windowKey: raw.windowKey }
    }
    return { ok: false as const, raw }
  }, claimItem)

  if (!claimResult.ok) {
    throw new Error(
      `window.claim failed for bot ${JSON.stringify(claimItem)}: ${JSON.stringify(claimResult)}`
    )
  }
  const windowKey = claimResult.windowKey
  const botPage = await findPageByWindowKey(app, windowKey)
  await botPage.waitForLoadState('domcontentloaded')

  let firstFrameAt: number | null = null
  await expect
    .poll(
      async () => {
        firstFrameAt = await botPage
          .evaluate(() =>
            typeof window.__mwFirstBotChatFrame === 'number' ? window.__mwFirstBotChatFrame : null
          )
          .catch(() => null)
        return firstFrameAt
      },
      { timeout: 30_000, message: `Bot window "${windowKey}" never painted its first chat frame` }
    )
    .not.toBeNull()

  const createdAt = await app.evaluate(async ({ BrowserWindow }, targetKey) => {
    const map = globalThis.__mwCreatedByWebContentsId
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) {
        continue
      }
      const key = await win.webContents
        .executeJavaScript('window.api?.ownership?.windowKey ?? "main"')
        .catch(() => null)
      if (key === targetKey) {
        return map?.get(win.webContents.id) ?? null
      }
    }
    return null
  }, windowKey)

  if (createdAt === null) {
    throw new Error(`Missing browser-window-created timestamp for ${windowKey}`)
  }
  const rawMarks = await botPage
    .evaluate(() => window.__mwBootMarks ?? {})
    .catch((): Record<string, number> => ({}))
  const bootMarks = Object.fromEntries(
    Object.entries(rawMarks).map(([k, v]) => [k, Math.round(v - createdAt)])
  )
  return {
    windowKey,
    page: botPage,
    openMs: Math.round(firstFrameAt! - createdAt),
    bootMarks
  }
}

async function releaseWindowAndWaitClosed(
  app: ElectronApplication,
  mainPage: Page,
  windowKey: string
): Promise<void> {
  const released = await mainPage.evaluate(async (key) => {
    const response = await window.api.runtime.call({
      method: 'window.release',
      params: { windowKey: key }
    })
    const raw =
      response && typeof response === 'object' && 'result' in response ? response.result : null
    return Boolean(raw && typeof raw === 'object' && 'ok' in raw && raw.ok === true)
  }, windowKey)
  expect(released, `window.release failed for "${windowKey}"`).toBe(true)

  await expect
    .poll(
      async () => {
        for (const candidate of app.windows()) {
          if (candidate.isClosed()) {
            continue
          }
          const key = await candidate
            .evaluate(() => window.api?.ownership?.windowKey ?? 'main')
            .catch(() => null)
          if (key === windowKey) {
            return true
          }
        }
        return false
      },
      { timeout: 15_000, message: `Released bot window "${windowKey}" did not close` }
    )
    .toBe(false)
}

test.describe.configure({ mode: 'serial' })

let botMeasured: BotBudgetMeasurement | null = null

test.beforeAll(
  async (
    // oxlint-disable-next-line no-empty-pattern -- owns its single production measurement launch
    {},
    testInfo
  ) => {
    test.skip(!LAYOUT_OWNER_SWITCH_ON, 'multi-window bot budgets run in the switch-on lane')
    test.setTimeout(300_000)

    const wsRoot = mkdtempSync(path.join(os.tmpdir(), 'orca-mw-bot-budgets-'))
    const mainFolder = path.join(wsRoot, 'main-stream')
    mkdirSync(mainFolder, { recursive: true })
    writeFileSync(path.join(mainFolder, 'README.md'), '# main-stream\n')
    const repoPath = createSeededTestRepo({ publishPath: false })
    const stub = installClaudeStubBin(wsRoot)

    const ciVirtualDisplayEnv: Record<string, string> =
      process.env.CI === 'true' &&
      process.platform === 'linux' &&
      process.env.ORCA_BACKGROUND_LAUNCH !== '1'
        ? { ORCA_E2E_HEADFUL: '1', ORCA_E2E_HEADLESS: '' }
        : {}

    const session = createRestartSession(testInfo, {
      NODE_ENV: 'production',
      ORCA_LAYOUT_OWNER: 'main',
      ORCA_LAYOUT_SAVE_DIVERGENCE_LOG: '',
      ORCA_LAYOUT_CACHE_ORACLE: '',
      PATH: `${stub.binDir}${path.delimiter}${process.env.PATH ?? ''}`
    })

    let app: ElectronApplication | undefined
    try {
      const launched = await session.launch({
        extraEnv: ciVirtualDisplayEnv,
        extraArgs: [
          '--disable-renderer-backgrounding',
          '--disable-backgrounding-occluded-windows',
          '--disable-features=MacWebContentsOcclusion'
        ],
        beforeFirstWindow: async (electronApp) => {
          await electronApp.evaluate(({ app: eApp, BrowserWindow }) => {
            const createdMap = new Map<number, number>()
            globalThis.__mwCreatedByWebContentsId = createdMap
            const firstChatFrameProbeScript = `(() => {
              const marks = { domReady: performance.timeOrigin + performance.now() };
              window.__mwBootMarks = marks;
              const check = () => {
                if (!marks.store && window.__store) marks.store = performance.timeOrigin + performance.now();
                if (!marks.sessionReady && window.__store?.getState?.()?.workspaceSessionReady) {
                  marks.sessionReady = performance.timeOrigin + performance.now();
                }
                const hasHeader = Boolean(document.querySelector('[data-bot-window-header]'));
                const hasChat = Boolean(
                  document.querySelector('[data-native-chat-root="true"] [data-native-chat-prompt-editor="true"], [data-native-chat-root="true"] [role="textbox"]')
                );
                if (hasHeader && hasChat) {
                  marks.painted = performance.timeOrigin + performance.now();
                  clearInterval(poller);
                  requestAnimationFrame(() => {
                    window.__mwFirstBotChatFrame = performance.timeOrigin + performance.now();
                  });
                }
              };
              const poller = setInterval(check, 5);
              check();
            })()`
            const trackWindow = (win: Electron.BrowserWindow): void => {
              // ast-grep-ignore: test-no-wall-clock -- Records exact BrowserWindow creation time for bot warm-open TTFP budget.
              createdMap.set(win.webContents.id, performance.timeOrigin + performance.now())
              win.webContents.setBackgroundThrottling(false)
              win.webContents.on('dom-ready', () => {
                void win.webContents.executeJavaScript(firstChatFrameProbeScript).catch(() => {})
              })
            }
            for (const existing of BrowserWindow.getAllWindows()) {
              trackWindow(existing)
            }
            eApp.on('browser-window-created', (_event, win) => {
              trackWindow(win)
            })
          })
        }
      })
      app = launched.app
      const mainPage = launched.page
      await waitForSessionReady(mainPage)

      await mainPage.evaluate(async (wrapperPath) => {
        await window.__store!.getState().updateSettings({
          nativeChatProviders: { claude: true, codex: true },
          defaultTuiAgent: 'claude',
          claudeCodeThemeSyncOffer: 'settled',
          agentCmdOverrides: { claude: wrapperPath }
        })
      }, stub.wrapperPath)

      const { repoId } = await mainPage.evaluate(
        async ({ folder, gitRepo }) => {
          const addedFolder = await window.api.repos.add({ path: folder, kind: 'folder' })
          if ('error' in addedFolder) {
            throw new Error(addedFolder.error)
          }
          const addedRepo = await window.api.repos.add({ path: gitRepo })
          if ('error' in addedRepo) {
            throw new Error(addedRepo.error)
          }
          await window.__store!.getState().fetchRepos({ runtimeEnvironmentId: null })
          return { repoId: addedRepo.repo.id }
        },
        { folder: mainFolder, gitRepo: repoPath }
      )

      let mainWsId = ''
      await expect
        .poll(
          async () => {
            mainWsId = await mainPage.evaluate(async (dir) => {
              const response = await window.api.runtime.call({
                method: 'worktree.list',
                params: { limit: 50 }
              })
              const rawResult =
                response && typeof response === 'object' && 'result' in response
                  ? response.result
                  : null
              const list =
                rawResult &&
                typeof rawResult === 'object' &&
                'worktrees' in rawResult &&
                Array.isArray(rawResult.worktrees)
                  ? rawResult.worktrees
                  : []
              const match = list.find((entry): entry is { id: string; path: string } =>
                Boolean(
                  entry &&
                  typeof entry === 'object' &&
                  'id' in entry &&
                  'path' in entry &&
                  entry.path === dir
                )
              )
              return match?.id ?? ''
            }, mainFolder)
            return mainWsId
          },
          { timeout: 30_000, message: 'Main folder workspace did not surface in worktree.list' }
        )
        .not.toBe('')

      const createdBot = await mainPage.evaluate(async () => {
        const response = await window.api.runtime.call({
          method: 'bots.create',
          params: { name: 'Budget bot', agent: 'claude' }
        })
        const raw =
          response && typeof response === 'object' && 'result' in response ? response.result : null
        const rawBot = raw && typeof raw === 'object' && 'bot' in raw ? raw.bot : null
        if (
          !rawBot ||
          typeof rawBot !== 'object' ||
          !('id' in rawBot) ||
          !('folderWorkspaceId' in rawBot) ||
          typeof rawBot.id !== 'string' ||
          typeof rawBot.folderWorkspaceId !== 'string'
        ) {
          throw new Error(`bots.create failed: ${JSON.stringify(response)}`)
        }
        return { id: rawBot.id, folderWorkspaceId: rawBot.folderWorkspaceId }
      })
      const botId = createdBot.id
      const botHomeKey = folderWorkspaceKey(createdBot.folderWorkspaceId)

      let homeSessionId = ''
      await expect
        .poll(
          async () => {
            homeSessionId = await mainPage.evaluate(async (id) => {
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
            }, botId)
            return homeSessionId
          },
          { timeout: 30_000, message: 'Bot Home Chat session id never populated' }
        )
        .not.toBe('')

      // Open two side chats beside Home Chat so the bot home holds 3 open chats per §9.4.
      const startAndOpenSideChat = async (prompt: string): Promise<string> => {
        const sessionId = await mainPage.evaluate(async (id) => {
          const started = await window.api.runtime.call({
            method: 'bots.session.start',
            params: { botId: id, agent: 'claude' }
          })
          const raw =
            started && typeof started === 'object' && 'result' in started ? started.result : null
          const sid =
            raw &&
            typeof raw === 'object' &&
            'sessionId' in raw &&
            typeof raw.sessionId === 'string'
              ? raw.sessionId
              : ''
          if (!sid) {
            throw new Error(`bots.session.start failed: ${JSON.stringify(started)}`)
          }
          await window.api.runtime.call({
            method: 'bots.chats.open',
            params: { bot: id, chatId: sid, focus: true }
          })
          return sid
        }, botId)

        let sideTabId: string | null = null
        await expect
          .poll(
            async () => {
              sideTabId = await mainPage.evaluate(
                ({ homeKey, sid }) => {
                  const tabs = window.__store?.getState().unifiedTabsByWorktree[homeKey] ?? []
                  return (
                    tabs.find(
                      (entry) => entry.contentType === 'agent-session' && entry.entityId === sid
                    )?.id ?? null
                  )
                },
                { homeKey: botHomeKey, sid: sessionId }
              )
              return sideTabId
            },
            { timeout: 20_000, message: `Side chat tab for "${sessionId}" never appeared` }
          )
          .not.toBeNull()

        await mainPage.evaluate(
          ({ homeKey, tabId }) => {
            const store = window.__store!.getState()
            store.setActiveView('terminal')
            store.setActiveWorktree(homeKey)
            store.activateTab(tabId, { worktreeId: homeKey })
          },
          { homeKey: botHomeKey, tabId: sideTabId! }
        )
        const chat = mainPage.locator('[data-native-chat-root="true"]:visible').first()
        await expect(chat).toBeVisible({ timeout: 30_000 })
        await chat.getByRole('textbox').click()
        await mainPage.keyboard.type(prompt)
        await chat.getByRole('button', { name: 'Send', exact: true }).click()
        await expect(chat.getByText('Stub reply.').first()).toBeVisible({ timeout: 30_000 })
        return sessionId
      }

      const sideSession1 = await startAndOpenSideChat('side chat 1 seed')
      const sideSession2 = await startAndOpenSideChat('side chat 2 seed')
      await mainPage.evaluate(
        ({ homeKey, sid }) => {
          const store = window.__store!.getState()
          store.setActiveView('terminal')
          store.setActiveWorktree(homeKey)
          const tab = (store.unifiedTabsByWorktree[homeKey] ?? []).find(
            (entry) => entry.contentType === 'agent-session' && entry.entityId === sid
          )
          if (tab) {
            store.activateTab(tab.id, { worktreeId: homeKey })
          }
        },
        { homeKey: botHomeKey, sid: homeSessionId }
      )
      const botSessionIds = [homeSessionId, sideSession1, sideSession2]

      const ptyMain = await mountShellTerminal(mainPage, mainWsId)
      await pauseMeasurementWindow(5_000)

      // 1) Clean 1-window idle baseline memory (bot home + 3 open chats in main, before 10-worktree lag test).
      const sampleMainV8HeapMb = () =>
        app!.evaluate(() => Math.round((process.memoryUsage().heapUsed / (1024 * 1024)) * 10) / 10)
      const baselineMem = await sampleProcessMemory(app)
      const baselineMainHeapMb = await sampleMainV8HeapMb()

      // 2) Cold bot window pop-out + 2-window idle memory footprint & whole-app increment (§9.4).
      const botClaim = {
        kind: 'bot' as const,
        hostId: 'local' as const,
        homeWorkspaceKey: botHomeKey,
        botId
      }
      const coldBot = await openBotPopoutAndMeasure(app, mainPage, botClaim)
      await pauseMeasurementWindow(5_000)
      const twoWindowMem = await sampleProcessMemory(app)
      const twoWindowMainHeapMb = await sampleMainV8HeapMb()
      const botProc = twoWindowMem.procs.find((proc) => proc.windowKeys.includes(coldBot.windowKey))
      if (!botProc) {
        throw new Error(`Could not locate renderer process for bot window "${coldBot.windowKey}"`)
      }
      const botAppIncrementMb =
        Math.round((twoWindowMem.totalPssMb - baselineMem.totalPssMb) * 10) / 10

      // 3) 3 warm reopens of the bot window on home with 3 open chats (§9.4 warm open budget).
      const botWarmOpenSamplesMs: number[] = []
      const botWarmBootMarksSamples: Record<string, number>[] = []
      await releaseWindowAndWaitClosed(app, mainPage, coldBot.windowKey)
      await pauseMeasurementWindow(1_500)
      const afterCloseMem = await sampleProcessMemory(app)
      const afterCloseMainHeapMb = await sampleMainV8HeapMb()
      for (let sample = 0; sample < WARM_REOPEN_SAMPLES; sample += 1) {
        const reopened = await openBotPopoutAndMeasure(app, mainPage, botClaim)
        botWarmOpenSamplesMs.push(reopened.openMs)
        botWarmBootMarksSamples.push(reopened.bootMarks)
        await releaseWindowAndWaitClosed(app, mainPage, reopened.windowKey)
        await pauseMeasurementWindow(1_000)
      }

      // 4) Create 10 worker worktrees under the bot home, then measure pop-out & move-back main lag p99 (§9.4).
      await mainPage.evaluate(
        async ({ repo, homeKey, count }) => {
          for (let i = 1; i <= count; i += 1) {
            await window.api.worktrees.create({
              repoId: repo,
              name: `bot-budget-w${i}`,
              parentWorkspace: homeKey,
              setupDecision: 'skip'
            })
          }
          await window.__store!.getState().fetchWorktrees(repo)
        },
        { repo: repoId, homeKey: botHomeKey, count: BOT_WORKER_COUNT }
      )
      await pauseMeasurementWindow(2_000)

      const botBootLagSamples: MainLagSummary[] = []
      const botMoveBackLagSamples: MainLagSummary[] = []
      let activeBot: Awaited<ReturnType<typeof openBotPopoutAndMeasure>> | null = null
      for (let sample = 0; sample < WARM_REOPEN_SAMPLES; sample += 1) {
        await startMainEventLoopMonitor(app)
        const reopened = await openBotPopoutAndMeasure(app, mainPage, botClaim)
        botBootLagSamples.push(await stopMainEventLoopMonitor(app))
        if (sample < WARM_REOPEN_SAMPLES - 1) {
          await startMainEventLoopMonitor(app)
          await releaseWindowAndWaitClosed(app, mainPage, reopened.windowKey)
          botMoveBackLagSamples.push(await stopMainEventLoopMonitor(app))
          await pauseMeasurementWindow(1_000)
        } else {
          // One final move-back sample before reopening for isolation & composer probes.
          await startMainEventLoopMonitor(app)
          await releaseWindowAndWaitClosed(app, mainPage, reopened.windowKey)
          botMoveBackLagSamples.push(await stopMainEventLoopMonitor(app))
          await pauseMeasurementWindow(1_000)
          activeBot = await openBotPopoutAndMeasure(app, mainPage, botClaim)
        }
      }
      if (!activeBot) {
        throw new Error('Bot 10-worker lag loop produced no active bot window')
      }
      const botWarmOpenMedianMs = median(botWarmOpenSamplesMs)
      const botBootLagP99MedianMs = median(botBootLagSamples.map((sample) => sample.p99))
      const botMoveBackLagP99MedianMs = median(botMoveBackLagSamples.map((sample) => sample.p99))

      // 4) Streaming chat isolation & zero main host reads while the bot is popped out (§9.4).
      await startBotWindowIsolationProbe(app, { botId, botHomeKey, botSessionIds })
      const botChat = activeBot.page.locator('[data-native-chat-root="true"]:visible').first()
      await expect(botChat).toBeVisible({ timeout: 20_000 })
      await botChat.getByRole('textbox').click()
      await activeBot.page.keyboard.type('stream-load')
      await botChat.getByRole('button', { name: 'Send', exact: true }).click()
      await expect(botChat).toContainText('Step 1:', { timeout: 20_000 })
      await pauseMeasurementWindow(2_500)
      const stopButton = botChat.locator('[data-native-chat-critical-action="stop"]').first()
      if (await stopButton.isVisible().catch(() => false)) {
        await stopButton.click()
      }
      await pauseMeasurementWindow(500)
      const isolation = await stopBotWindowIsolationProbe(app)

      // 5) Composer typing p95 and 0 long frames in bot window while main streams 1 MB/s (§9.4).
      const stormPidFile = path.join(wsRoot, 'bot-budget-storm.pid')
      await mainPage.evaluate(
        ({ id, cmd }) => {
          window.api.pty.write(id, `${cmd}\r`, 'driving')
        },
        { id: ptyMain, cmd: buildStormOutputCommand(STREAM_BYTES_PER_SECOND, 30, stormPidFile) }
      )
      await pauseMeasurementWindow(2_000)
      await startFrameMonitor(activeBot.page)
      await pauseMeasurementWindow(4_000)
      const botFrames = await stopFrameMonitor(activeBot.page)
      const composerTyping = await measureComposerTypingLatency(
        app,
        activeBot.page,
        activeBot.windowKey,
        TYPING_KEY_COUNT
      )
      stopStormProcess(stormPidFile)
      await mainPage.evaluate((id) => {
        window.api.pty.write(id, '\x03', 'driving')
      }, ptyMain)

      botMeasured = {
        baselineMem,
        twoWindowMem,
        botRendererFootprintMb: botProc.privateMb,
        botRendererPssMb: botProc.pssMb,
        botRendererRssMb: botProc.rssMb,
        botAppIncrementMb,
        botColdOpenMs: coldBot.openMs,
        botWarmOpenSamplesMs,
        botWarmOpenMedianMs,
        botBootLagSamples,
        botBootLagP99MedianMs,
        botMoveBackLagSamples,
        botMoveBackLagP99MedianMs,
        isolation,
        botFrames,
        composerTyping
      }

      const briefProcs = (mem: MemorySnapshot) =>
        mem.procs.map((p) => ({ type: p.type, win: p.windowKeys, pss: p.pssMb, priv: p.privateMb }))
      console.log(
        `multi-window-bot-budgets ${process.platform} ${JSON.stringify({
          botRendererFootprintMb: botMeasured.botRendererFootprintMb,
          botRendererPssMb: botMeasured.botRendererPssMb,
          botRendererRssMb: botMeasured.botRendererRssMb,
          botAppIncrementMb: botMeasured.botAppIncrementMb,
          baselineTotalPssMb: botMeasured.baselineMem.totalPssMb,
          twoWindowTotalPssMb: botMeasured.twoWindowMem.totalPssMb,
          afterCloseTotalPssMb: afterCloseMem.totalPssMb,
          mainV8HeapMb: {
            baseline: baselineMainHeapMb,
            twoWindow: twoWindowMainHeapMb,
            afterClose: afterCloseMainHeapMb
          },
          baselineProcs: briefProcs(botMeasured.baselineMem),
          twoWindowProcs: briefProcs(botMeasured.twoWindowMem),
          botColdOpenMs: botMeasured.botColdOpenMs,
          botColdBootMarks: coldBot.bootMarks,
          botWarmOpenSamplesMs: botMeasured.botWarmOpenSamplesMs,
          botWarmOpenMedianMs: botMeasured.botWarmOpenMedianMs,
          botWarmBootMarksSamples,
          botBootLagSamples: botMeasured.botBootLagSamples,
          botBootLagP99MedianMs: botMeasured.botBootLagP99MedianMs,
          botMoveBackLagSamples: botMeasured.botMoveBackLagSamples,
          botMoveBackLagP99MedianMs: botMeasured.botMoveBackLagP99MedianMs,
          isolation: botMeasured.isolation,
          botFrames: botMeasured.botFrames,
          composerTyping: botMeasured.composerTyping
        })}`
      )
    } finally {
      await session.dispose(app)
      rmSync(wsRoot, { recursive: true, force: true })
      rmSync(repoPath, { recursive: true, force: true })
    }
  }
)

test(`bot window renderer footprint stays <= ${BOT_RENDERER_FOOTPRINT_BUDGET_MB} MB on home with 3 open chats`, (// oxlint-disable-next-line no-empty-pattern -- reads shared measurement
{}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'multi-window bot budgets run in the switch-on lane')
  expect(botMeasured).not.toBeNull()
  testInfo.annotations.push({
    type: 'multi-window-bot-budget',
    description: `bot renderer private=${botMeasured!.botRendererFootprintMb} MB, pss=${botMeasured!.botRendererPssMb} MB, rss=${botMeasured!.botRendererRssMb} MB`
  })
  expect(botMeasured!.botRendererFootprintMb).toBeLessThanOrEqual(BOT_RENDERER_FOOTPRINT_BUDGET_MB)
})

test(`whole-app memory increment per bot window stays <= ${BOT_APP_INCREMENT_CI_GUARD_MB} MB CI guard`, (// oxlint-disable-next-line no-empty-pattern -- reads shared measurement
{}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'multi-window bot budgets run in the switch-on lane')
  expect(botMeasured).not.toBeNull()
  testInfo.annotations.push({
    type: 'multi-window-bot-budget',
    description: `bot app increment=${botMeasured!.botAppIncrementMb} MB (baseline=${botMeasured!.baselineMem.totalPssMb} MB -> 2 windows=${botMeasured!.twoWindowMem.totalPssMb} MB)`
  })
  expect(botMeasured!.botAppIncrementMb).toBeLessThanOrEqual(BOT_APP_INCREMENT_CI_GUARD_MB)
})

test(`bot window warm open median (${WARM_REOPEN_SAMPLES} samples) stays <= ${WARM_OPEN_CI_GUARD_MS} ms CI guard and 10-worker pop-out/move-back lag p99 <= ${MAIN_BOOT_LAG_P99_CI_GUARD_MS} ms`, (// oxlint-disable-next-line no-empty-pattern -- reads shared measurement
{}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'multi-window bot budgets run in the switch-on lane')
  expect(botMeasured).not.toBeNull()
  const bootP99s = botMeasured!.botBootLagSamples.map((sample) => sample.p99)
  const moveBackP99s = botMeasured!.botMoveBackLagSamples.map((sample) => sample.p99)
  testInfo.annotations.push({
    type: 'multi-window-bot-budget',
    description: `botWarmOpenMedian=${botMeasured!.botWarmOpenMedianMs} ms samples=[${botMeasured!.botWarmOpenSamplesMs.join(', ')}] coldOpen=${botMeasured!.botColdOpenMs} ms, bootLagP99Median=${botMeasured!.botBootLagP99MedianMs} ms [${bootP99s.join(', ')}], moveBackLagP99Median=${botMeasured!.botMoveBackLagP99MedianMs} ms [${moveBackP99s.join(', ')}]`
  })
  expect(botMeasured!.botWarmOpenMedianMs).toBeLessThanOrEqual(WARM_OPEN_CI_GUARD_MS)
  expect(botMeasured!.botBootLagP99MedianMs).toBeLessThanOrEqual(MAIN_BOOT_LAG_P99_CI_GUARD_MS)
  expect(botMeasured!.botMoveBackLagP99MedianMs).toBeLessThanOrEqual(MAIN_BOOT_LAG_P99_CI_GUARD_MS)
})

test('popped-out bot causes zero main host reads, zero main layout frames, and zero main transcript events while streaming', (// oxlint-disable-next-line no-empty-pattern -- reads shared measurement
{}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'multi-window bot budgets run in the switch-on lane')
  expect(botMeasured).not.toBeNull()
  testInfo.annotations.push({
    type: 'multi-window-bot-budget',
    description: `mainBotHostReads=${botMeasured!.isolation.mainBotHostReads} (${botMeasured!.isolation.mainBotHostReadMethods.join(', ')}), mainBotHomeLayoutFrames=${botMeasured!.isolation.mainBotHomeLayoutFrames}, mainBotTranscriptEvents=${botMeasured!.isolation.mainBotTranscriptEvents}`
  })
  expect(botMeasured!.isolation.mainBotHostReads).toBe(0)
  expect(botMeasured!.isolation.mainBotHomeLayoutFrames).toBe(0)
  expect(botMeasured!.isolation.mainBotTranscriptEvents).toBe(0)
})

test(`bot composer typing input p95 <= ${TYPING_PARSED_P95_BUDGET_MS} ms, drawn p95 <= ${TYPING_DRAWN_P95_60HZ_BUDGET_MS} ms (60 Hz), and ${LONG_FRAMES_BUDGET} long frames while main streams 1 MB/s`, (// oxlint-disable-next-line no-empty-pattern -- reads shared measurement
{}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'multi-window bot budgets run in the switch-on lane')
  expect(botMeasured).not.toBeNull()
  testInfo.annotations.push({
    type: 'multi-window-bot-budget',
    description: `composer n=${botMeasured!.composerTyping.count} inputP95=${botMeasured!.composerTyping.echoParsedP95} ms p50=${botMeasured!.composerTyping.p50} ms drawnP95=${botMeasured!.composerTyping.p95} ms p99=${botMeasured!.composerTyping.p99} ms, frames=${botMeasured!.botFrames.frames} longFrames50=${botMeasured!.botFrames.longFrames50}`
  })
  expect(botMeasured!.composerTyping.count).toBeGreaterThanOrEqual(40)
  expect(botMeasured!.composerTyping.echoParsedP95).toBeLessThanOrEqual(TYPING_PARSED_P95_BUDGET_MS)
  expect(botMeasured!.composerTyping.p95).toBeLessThanOrEqual(TYPING_DRAWN_P95_60HZ_BUDGET_MS)
  expect(botMeasured!.botFrames.frames).toBeGreaterThan(20)
  expect(botMeasured!.botFrames.longFrames50).toBe(LONG_FRAMES_BUDGET)
})
