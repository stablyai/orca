import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ElectronApplication } from '@stablyai/playwright-test'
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
import {
  installClaudeStubBin,
  measureComposerTypingLatency
} from './helpers/multi-window-bot-composer-probe'
import {
  startBotWindowIsolationProbe,
  stopBotWindowIsolationProbe,
  type BotIsolationProbeResult
} from './helpers/multi-window-bot-isolation-probe'
import {
  captureMainHeapDiffOnCycle,
  captureMainMemoryDiagnostics,
  forceMainGc,
  summarizeDiag,
  type HeapConstructorDelta,
  type MainMemoryDiagnostics
} from './helpers/multi-window-bot-memory-probe'
import {
  mountShellTerminal,
  openBotPopoutAndMeasure,
  openWorkspacePopoutAndMeasure,
  releaseWindowAndWaitClosed
} from './helpers/multi-window-bot-window-lifecycle'

// Multi-window bot pop-out B6 (§9.4) CI performance budgets (Linux Xvfb 60 Hz):
// - Bot window renderer footprint <= 200 MB on home with 3 open chats
// - Whole-app memory increment per bot window <= 300 MB, and main memory returns to baseline across N open/close cycles
// - Bot window warm open median (5 samples) <= workspace warm open median + 700 ms (and <= 2300 ms absolute ceiling)
// - Pop-out and move-back of a bot with 10 workers: main lag p99 <= 85 ms CI guard (50 ms desktop target)
// - Zero per-bot host reads from main while popped out; zero main layout/transcript events (with bot-window positive control > 0)
// - Composer typing input p95 <= 16 ms, drawn p95 <= 25 ms (60 Hz), and 0 long frames while main streams 1 MB/s

const BOT_RENDERER_FOOTPRINT_BUDGET_MB = 200
const BOT_APP_INCREMENT_BUDGET_MB = 300
const BOT_MEMORY_CYCLE_COUNT = 7
const BOT_LEAK_START_CYCLE = 2
const BOT_LEAK_SPAN_CYCLES = BOT_MEMORY_CYCLE_COUNT - BOT_LEAK_START_CYCLE
const BOT_CYCLE_PSS_GROWTH_PER_CYCLE_MB = 5
const BOT_CYCLE_PSS_GROWTH_TOLERANCE_MB = BOT_LEAK_SPAN_CYCLES * BOT_CYCLE_PSS_GROWTH_PER_CYCLE_MB
const BOT_CYCLE_MAIN_HEAP_GROWTH_TOLERANCE_MB = 15
const WARM_OPEN_RELATIVE_SLACK_MS = 700
const WARM_OPEN_ABSOLUTE_CEILING_MS = 2300
const TYPING_PARSED_P95_BUDGET_MS = 16
const TYPING_DRAWN_P95_60HZ_BUDGET_MS = 25
const MAIN_BOOT_LAG_P99_CI_GUARD_MS = 85
const LONG_FRAMES_BUDGET = 0

const WARM_REOPEN_SAMPLES = 5
const BOT_LAG_SAMPLES = 3
const BOT_WORKER_COUNT = 10
const STREAM_BYTES_PER_SECOND = 1_000_000
const TYPING_KEY_COUNT = 60

type BotBudgetMeasurement = {
  readonly baselineDiag: MainMemoryDiagnostics
  readonly open1Diag: MainMemoryDiagnostics
  readonly close2Diag: MainMemoryDiagnostics
  readonly open3Diag: MainMemoryDiagnostics
  readonly closeLastDiag: MainMemoryDiagnostics
  readonly botRendererFootprintMb: number
  readonly botRendererPssMb: number
  readonly botRendererRssMb: number
  readonly botWarmAppIncrementMb: number
  readonly botSteadyAppIncrementMb: number
  readonly close2ToCloseLastMainHeapDeltaMb: number
  readonly close2ToCloseLastBrowserPssDeltaMb: number
  readonly close2ToCloseLastTotalPssDeltaMb: number
  readonly workspaceWarmOpenSamplesMs: readonly number[]
  readonly workspaceWarmOpenMedianMs: number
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

const round1 = (value: number): number => Math.round(value * 10) / 10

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

test.describe.configure({ mode: 'serial' })

let botMeasured: BotBudgetMeasurement | null = null

test.beforeAll(
  async (
    // oxlint-disable-next-line no-empty-pattern -- owns its single production measurement launch
    {},
    testInfo
  ) => {
    test.skip(!LAYOUT_OWNER_SWITCH_ON, 'multi-window bot budgets run in the switch-on lane')
    // Single production Electron launch measuring workspace reference, 5-cycle bot memory, warm-open, lag, isolation, and typing.
    test.setTimeout(360_000)

    const wsRoot = mkdtempSync(path.join(os.tmpdir(), 'orca-mw-bot-budgets-'))
    const mainFolder = path.join(wsRoot, 'main-stream')
    const wsRefFolder = path.join(wsRoot, 'ws-ref')
    mkdirSync(mainFolder, { recursive: true })
    mkdirSync(wsRefFolder, { recursive: true })
    writeFileSync(path.join(mainFolder, 'README.md'), '# main-stream\n')
    writeFileSync(path.join(wsRefFolder, 'README.md'), '# ws-ref\n')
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
          '--js-flags=--expose-gc',
          '--disable-renderer-backgrounding',
          '--disable-backgrounding-occluded-windows',
          '--disable-features=MacWebContentsOcclusion'
        ],
        beforeFirstWindow: async (electronApp) => {
          await electronApp.evaluate(({ app: eApp, BrowserWindow }) => {
            const createdMap = new Map<number, number>()
            globalThis.__mwCreatedByWebContentsId = createdMap
            const firstFrameProbeScript = `(() => {
              const marks = { domReady: performance.timeOrigin + performance.now() };
              window.__mwBootMarks = marks;
              const check = () => {
                if (!marks.store && window.__store) marks.store = performance.timeOrigin + performance.now();
                if (!marks.sessionReady && window.__store?.getState?.()?.workspaceSessionReady) {
                  marks.sessionReady = performance.timeOrigin + performance.now();
                }
                const kind = window.api?.ownership?.windowKind;
                if (kind === 'bot') {
                  const hasHeader = Boolean(document.querySelector('[data-bot-window-sidebar]'));
                  if (hasHeader && !marks.headerMounted) marks.headerMounted = performance.timeOrigin + performance.now();
                  const hasChat = Boolean(
                    document.querySelector('[data-native-chat-root="true"] [data-native-chat-prompt-editor="true"], [data-native-chat-root="true"] [role="textbox"]')
                  );
                  if (hasChat && !marks.chatMounted) marks.chatMounted = performance.timeOrigin + performance.now();
                  if (hasHeader && hasChat) {
                    marks.painted = performance.timeOrigin + performance.now();
                    clearInterval(poller);
                    requestAnimationFrame(() => {
                      window.__mwFirstBotChatFrame = performance.timeOrigin + performance.now();
                    });
                  }
                  return;
                }
                const managers = window.__paneManagers ? [...window.__paneManagers.values()] : [];
                const hasContent = managers.some((m) =>
                  (m.getPanes?.() ?? []).some((p) => (p.terminal?.buffer?.active?.length ?? 0) > 1)
                );
                const hasDom = Boolean(document.querySelector('.xterm-rows, .xterm-screen canvas'));
                if (hasContent && hasDom) {
                  marks.painted = performance.timeOrigin + performance.now();
                  clearInterval(poller);
                  requestAnimationFrame(() => {
                    window.__mwFirstTerminalFrame = performance.timeOrigin + performance.now();
                  });
                }
              };
              const poller = setInterval(check, 5);
              check();
            })()`
            const trackWindow = (win: Electron.BrowserWindow): void => {
              // ast-grep-ignore: test-no-wall-clock -- Records exact BrowserWindow creation time for warm-open TTFP budget.
              createdMap.set(win.webContents.id, performance.timeOrigin + performance.now())
              win.webContents.setBackgroundThrottling(false)
              win.webContents.on('dom-ready', () => {
                void win.webContents.executeJavaScript(firstFrameProbeScript).catch(() => {})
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
      const runningApp = launched.app
      app = runningApp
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
        async ({ folderMain, folderRef, gitRepo }) => {
          for (const folder of [folderMain, folderRef]) {
            const addedFolder = await window.api.repos.add({ path: folder, kind: 'folder' })
            if ('error' in addedFolder) {
              throw new Error(addedFolder.error)
            }
          }
          const addedRepo = await window.api.repos.add({ path: gitRepo })
          if ('error' in addedRepo) {
            throw new Error(addedRepo.error)
          }
          await window.__store!.getState().fetchRepos({ runtimeEnvironmentId: null })
          return { repoId: addedRepo.repo.id }
        },
        { folderMain: mainFolder, folderRef: wsRefFolder, gitRepo: repoPath }
      )

      const resolveFolderWsId = async (dir: string, label: string): Promise<string> => {
        let wsId = ''
        await expect
          .poll(
            async () => {
              wsId = await mainPage.evaluate(async (targetDir) => {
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
                    entry.path === targetDir
                  )
                )
                return match?.id ?? ''
              }, dir)
              return wsId
            },
            { timeout: 30_000, message: `${label} did not surface in worktree.list` }
          )
          .not.toBe('')
        return wsId
      }

      const mainWsId = await resolveFolderWsId(mainFolder, 'Main folder workspace')
      const wsRefId = await resolveFolderWsId(wsRefFolder, 'Workspace pop-out reference folder')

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
        // Disable scheduled overnight background runs so CI runs during 03:00-08:00 UTC do not
        // launch a nightly tidy-up mid-cycle and pollute the close2->close7 memory measurement.
        const updated = await window.api.runtime.call({
          method: 'bots.update',
          params: {
            botId: rawBot.id,
            updates: { tidyUp: { on: false }, lookAround: { on: false } }
          }
        })
        if (updated && typeof updated === 'object' && 'error' in updated && updated.error) {
          throw new Error(`bots.update failed: ${JSON.stringify(updated)}`)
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

      await mountShellTerminal(mainPage, wsRefId, 'echo ws-ref-ready')
      const ptyMain = await mountShellTerminal(mainPage, mainWsId)
      await pauseMeasurementWindow(3_000)

      // 1) Same-run workspace pop-out reference for relative warm-open guard and apples-to-apples Browser delta.
      await forceMainGc(app)
      const wsBaselineDiag = await captureMainMemoryDiagnostics(app)
      const wsCold = await openWorkspacePopoutAndMeasure(app, mainPage, wsRefId)
      await pauseMeasurementWindow(2_000)
      const wsOpenDiag = await captureMainMemoryDiagnostics(app)
      await releaseWindowAndWaitClosed(app, mainPage, wsCold.windowKey)
      await pauseMeasurementWindow(1_500)
      await forceMainGc(app)
      const wsCloseDiag = await captureMainMemoryDiagnostics(app)

      const workspaceWarmOpenSamplesMs: number[] = []
      const workspaceWarmBootMarksSamples: Record<string, number>[] = []
      for (let sample = 0; sample < WARM_REOPEN_SAMPLES; sample += 1) {
        const reopened = await openWorkspacePopoutAndMeasure(app, mainPage, wsRefId)
        workspaceWarmOpenSamplesMs.push(reopened.openMs)
        workspaceWarmBootMarksSamples.push(reopened.bootMarks)
        await releaseWindowAndWaitClosed(app, mainPage, reopened.windowKey)
        await pauseMeasurementWindow(1_000)
      }
      const workspaceWarmOpenMedianMs = median(workspaceWarmOpenSamplesMs)
      await pauseMeasurementWindow(3_000)

      // 2) Clean 1-window baseline + 7 bot pop-out open/close cycles (memory footprint, settled warm/steady increment, close2->close7 leak guard, warm-open).
      await forceMainGc(app)
      const baselineDiag = await captureMainMemoryDiagnostics(app)
      const botClaim = {
        kind: 'bot' as const,
        hostId: 'local' as const,
        homeWorkspaceKey: botHomeKey,
        botId
      }

      const cycleOpenDiags: MainMemoryDiagnostics[] = []
      const cycleCloseDiags: MainMemoryDiagnostics[] = []
      let botColdOpenMs = 0
      let botColdBootMarks: Record<string, number> = {}
      const botWarmOpenSamplesMs: number[] = []
      const botWarmBootMarksSamples: Record<string, number>[] = []
      let botRendererFootprintMb = 0
      let botRendererPssMb = 0
      let botRendererRssMb = 0

      for (let cycle = 1; cycle <= BOT_MEMORY_CYCLE_COUNT; cycle += 1) {
        const opened = await openBotPopoutAndMeasure(app, mainPage, botClaim)
        if (cycle === 1) {
          botColdOpenMs = opened.openMs
          botColdBootMarks = opened.bootMarks
          await pauseMeasurementWindow(5_000)
        } else {
          if (botWarmOpenSamplesMs.length < WARM_REOPEN_SAMPLES) {
            botWarmOpenSamplesMs.push(opened.openMs)
            botWarmBootMarksSamples.push(opened.bootMarks)
          }
          await pauseMeasurementWindow(1_500)
        }
        const openDiag = await captureMainMemoryDiagnostics(app)
        cycleOpenDiags.push(openDiag)
        if (cycle === 1) {
          const botProc = openDiag.mem.procs.find((proc) =>
            proc.windowKeys.includes(opened.windowKey)
          )
          if (!botProc) {
            throw new Error(
              `Could not locate renderer process for bot window "${opened.windowKey}"`
            )
          }
          botRendererFootprintMb = botProc.privateMb
          botRendererPssMb = botProc.pssMb
          botRendererRssMb = botProc.rssMb
        }
        await releaseWindowAndWaitClosed(app, mainPage, opened.windowKey)
        await pauseMeasurementWindow(1_500)
        await forceMainGc(app)
        cycleCloseDiags.push(await captureMainMemoryDiagnostics(app))
      }

      const open1Diag = cycleOpenDiags[0]!
      const close2Diag = cycleCloseDiags[BOT_LEAK_START_CYCLE - 1]!
      const open3Diag = cycleOpenDiags[BOT_LEAK_START_CYCLE]!
      const closePrevDiag = cycleCloseDiags[BOT_MEMORY_CYCLE_COUNT - 2]!
      const openLastDiag = cycleOpenDiags[BOT_MEMORY_CYCLE_COUNT - 1]!
      const closeLastDiag = cycleCloseDiags[BOT_MEMORY_CYCLE_COUNT - 1]!
      const botWarmAppIncrementMb = round1(open3Diag.mem.totalPssMb - close2Diag.mem.totalPssMb)
      const botSteadyAppIncrementMb = round1(
        openLastDiag.mem.totalPssMb - closePrevDiag.mem.totalPssMb
      )
      const close2ToCloseLastMainHeapDeltaMb = round1(
        closeLastDiag.mainMemUsage.heapUsedMb - close2Diag.mainMemUsage.heapUsedMb
      )
      const close2ToCloseLastBrowserPssDeltaMb = round1(
        closeLastDiag.browserPssMb - close2Diag.browserPssMb
      )
      const close2ToCloseLastTotalPssDeltaMb = round1(
        closeLastDiag.mem.totalPssMb - close2Diag.mem.totalPssMb
      )

      let heapDiffOnCycle: HeapConstructorDelta[] | null = null
      if (close2ToCloseLastMainHeapDeltaMb > 5) {
        heapDiffOnCycle = await captureMainHeapDiffOnCycle(runningApp, async () => {
          const opened = await openBotPopoutAndMeasure(runningApp, mainPage, botClaim)
          await releaseWindowAndWaitClosed(runningApp, mainPage, opened.windowKey)
          await pauseMeasurementWindow(1_000)
        })
      }

      // 3) Create 10 worker worktrees under the bot home, then measure pop-out & move-back main lag p99 (§9.4).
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
      for (let sample = 0; sample < BOT_LAG_SAMPLES; sample += 1) {
        await startMainEventLoopMonitor(app)
        const reopened = await openBotPopoutAndMeasure(app, mainPage, botClaim)
        botBootLagSamples.push(await stopMainEventLoopMonitor(app))
        await startMainEventLoopMonitor(app)
        await releaseWindowAndWaitClosed(app, mainPage, reopened.windowKey)
        botMoveBackLagSamples.push(await stopMainEventLoopMonitor(app))
        await pauseMeasurementWindow(1_000)
        if (sample === BOT_LAG_SAMPLES - 1) {
          activeBot = await openBotPopoutAndMeasure(app, mainPage, botClaim)
        }
      }
      if (!activeBot) {
        throw new Error('Bot 10-worker lag loop produced no active bot window')
      }
      const botWarmOpenMedianMs = median(botWarmOpenSamplesMs)
      const botBootLagP99MedianMs = median(botBootLagSamples.map((sample) => sample.p99))
      const botMoveBackLagP99MedianMs = median(botMoveBackLagSamples.map((sample) => sample.p99))

      // 4) Streaming chat isolation & zero main host reads while popped out, with bot-window positive control (§9.4).
      await startBotWindowIsolationProbe(app, {
        botId,
        botHomeKey,
        botWindowKey: activeBot.windowKey,
        botSessionIds
      })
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
        { id: ptyMain, cmd: buildStormOutputCommand(STREAM_BYTES_PER_SECOND, 45, stormPidFile) }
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
        baselineDiag,
        open1Diag,
        close2Diag,
        open3Diag,
        closeLastDiag,
        botRendererFootprintMb,
        botRendererPssMb,
        botRendererRssMb,
        botWarmAppIncrementMb,
        botSteadyAppIncrementMb,
        close2ToCloseLastMainHeapDeltaMb,
        close2ToCloseLastBrowserPssDeltaMb,
        close2ToCloseLastTotalPssDeltaMb,
        workspaceWarmOpenSamplesMs,
        workspaceWarmOpenMedianMs,
        botColdOpenMs,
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

      const cycleTrend = cycleOpenDiags.map((openDiag, idx) => {
        const closeDiag = cycleCloseDiags[idx]!
        return {
          cycle: idx + 1,
          openTotalPssMb: openDiag.mem.totalPssMb,
          openBrowserPssMb: openDiag.browserPssMb,
          openMainHeapMb: openDiag.mainMemUsage.heapUsedMb,
          closeTotalPssMb: closeDiag.mem.totalPssMb,
          closeBrowserPssMb: closeDiag.browserPssMb,
          closeMainHeapMb: closeDiag.mainMemUsage.heapUsedMb
        }
      })

      console.log(
        `multi-window-bot-budgets ${process.platform} ${JSON.stringify({
          botRendererFootprintMb,
          botRendererPssMb,
          botRendererRssMb,
          botWarmAppIncrementMb,
          botSteadyAppIncrementMb,
          close2ToCloseLastMainHeapDeltaMb,
          close2ToCloseLastBrowserPssDeltaMb,
          close2ToCloseLastTotalPssDeltaMb,
          cycleTrend,
          wsRefMemory: {
            baseline: summarizeDiag(wsBaselineDiag),
            open: summarizeDiag(wsOpenDiag),
            close: summarizeDiag(wsCloseDiag)
          },
          botMemoryDiag: {
            baseline: summarizeDiag(baselineDiag),
            open1: summarizeDiag(open1Diag),
            close2: summarizeDiag(close2Diag),
            open3: summarizeDiag(open3Diag),
            closeLast: summarizeDiag(closeLastDiag)
          },
          heapDiffOnCycle,
          workspaceWarmOpenSamplesMs,
          workspaceWarmOpenMedianMs,
          workspaceWarmBootMarksSamples,
          botColdOpenMs,
          botColdBootMarks,
          botWarmOpenSamplesMs,
          botWarmOpenMedianMs,
          botWarmBootMarksSamples,
          botBootLagSamples,
          botBootLagP99MedianMs,
          botMoveBackLagSamples,
          botMoveBackLagP99MedianMs,
          isolation,
          botFrames,
          composerTyping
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

test(`whole-app memory increment per bot window stays <= ${BOT_APP_INCREMENT_BUDGET_MB} MB and stays within ${BOT_CYCLE_PSS_GROWTH_PER_CYCLE_MB} MB/cycle across closes ${BOT_LEAK_START_CYCLE}->${BOT_MEMORY_CYCLE_COUNT}`, (// oxlint-disable-next-line no-empty-pattern -- reads shared measurement
{}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'multi-window bot budgets run in the switch-on lane')
  expect(botMeasured).not.toBeNull()
  testInfo.annotations.push({
    type: 'multi-window-bot-budget',
    description: `warmIncrement(close2->open3)=${botMeasured!.botWarmAppIncrementMb} MB, steadyIncrement(close6->open7)=${botMeasured!.botSteadyAppIncrementMb} MB, close${BOT_LEAK_START_CYCLE}->close${BOT_MEMORY_CYCLE_COUNT} (${BOT_LEAK_SPAN_CYCLES} cycles): mainHeapDelta=${botMeasured!.close2ToCloseLastMainHeapDeltaMb} MB, browserPssDelta=${botMeasured!.close2ToCloseLastBrowserPssDeltaMb} MB, totalPssDelta=${botMeasured!.close2ToCloseLastTotalPssDeltaMb} MB`
  })
  expect(botMeasured!.botWarmAppIncrementMb).toBeLessThanOrEqual(BOT_APP_INCREMENT_BUDGET_MB)
  expect(botMeasured!.botSteadyAppIncrementMb).toBeLessThanOrEqual(BOT_APP_INCREMENT_BUDGET_MB)
  expect(botMeasured!.close2ToCloseLastMainHeapDeltaMb).toBeLessThanOrEqual(
    BOT_CYCLE_MAIN_HEAP_GROWTH_TOLERANCE_MB
  )
  expect(botMeasured!.close2ToCloseLastBrowserPssDeltaMb).toBeLessThanOrEqual(
    BOT_CYCLE_PSS_GROWTH_TOLERANCE_MB
  )
  expect(botMeasured!.close2ToCloseLastTotalPssDeltaMb).toBeLessThanOrEqual(
    BOT_CYCLE_PSS_GROWTH_TOLERANCE_MB
  )
})

test(`bot window warm open median stays <= workspace warm open + ${WARM_OPEN_RELATIVE_SLACK_MS} ms (<= ${WARM_OPEN_ABSOLUTE_CEILING_MS} ms) and 10-worker lag p99 <= ${MAIN_BOOT_LAG_P99_CI_GUARD_MS} ms`, (// oxlint-disable-next-line no-empty-pattern -- reads shared measurement
{}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'multi-window bot budgets run in the switch-on lane')
  expect(botMeasured).not.toBeNull()
  const bootP99s = botMeasured!.botBootLagSamples.map((sample) => sample.p99)
  const moveBackP99s = botMeasured!.botMoveBackLagSamples.map((sample) => sample.p99)
  const relativeLimit = botMeasured!.workspaceWarmOpenMedianMs + WARM_OPEN_RELATIVE_SLACK_MS
  testInfo.annotations.push({
    type: 'multi-window-bot-budget',
    description: `botWarmOpenMedian=${botMeasured!.botWarmOpenMedianMs} ms vs wsWarmOpenMedian=${botMeasured!.workspaceWarmOpenMedianMs} ms (limit=${relativeLimit} ms, abs=${WARM_OPEN_ABSOLUTE_CEILING_MS} ms), coldOpen=${botMeasured!.botColdOpenMs} ms, bootLagP99Median=${botMeasured!.botBootLagP99MedianMs} ms [${bootP99s.join(', ')}], moveBackLagP99Median=${botMeasured!.botMoveBackLagP99MedianMs} ms [${moveBackP99s.join(', ')}]`
  })
  expect(botMeasured!.botWarmOpenMedianMs).toBeLessThanOrEqual(relativeLimit)
  expect(botMeasured!.botWarmOpenMedianMs).toBeLessThanOrEqual(WARM_OPEN_ABSOLUTE_CEILING_MS)
  expect(botMeasured!.botBootLagP99MedianMs).toBeLessThanOrEqual(MAIN_BOOT_LAG_P99_CI_GUARD_MS)
  expect(botMeasured!.botMoveBackLagP99MedianMs).toBeLessThanOrEqual(MAIN_BOOT_LAG_P99_CI_GUARD_MS)
})

test('popped-out bot causes zero main host reads, zero main layout frames, and zero main transcript events while streaming', (// oxlint-disable-next-line no-empty-pattern -- reads shared measurement
{}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'multi-window bot budgets run in the switch-on lane')
  expect(botMeasured).not.toBeNull()
  const iso = botMeasured!.isolation
  testInfo.annotations.push({
    type: 'multi-window-bot-budget',
    description: `mainBotHostReads=${iso.mainBotHostReads} [${iso.mainBotHostReadMethods.join(', ')}], mainBotHomeLayoutFrames=${iso.mainBotHomeLayoutFrames}, mainBotTranscriptEvents=${iso.mainBotTranscriptEvents}, botWindowTranscriptEvents=${iso.botWindowTranscriptEvents} (positive control)`
  })
  expect(iso.botWindowTranscriptEvents).toBeGreaterThan(0)
  expect(iso.mainBotHostReads).toBe(0)
  expect(iso.mainBotHomeLayoutFrames).toBe(0)
  expect(iso.mainBotTranscriptEvents).toBe(0)
})

test(`composer typing p95 stays <= ${TYPING_PARSED_P95_BUDGET_MS} ms (drawn <= ${TYPING_DRAWN_P95_60HZ_BUDGET_MS} ms) with 0 long frames while main streams 1 MB/s`, (// oxlint-disable-next-line no-empty-pattern -- reads shared measurement
{}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'multi-window bot budgets run in the switch-on lane')
  expect(botMeasured).not.toBeNull()
  testInfo.annotations.push({
    type: 'multi-window-bot-budget',
    description: `typing parsed p95=${botMeasured!.composerTyping.echoParsedP95} ms, drawn p95=${botMeasured!.composerTyping.p95} ms (n=${botMeasured!.composerTyping.count}), longFrames=${botMeasured!.botFrames.longFrames50}, worstFrameGap=${botMeasured!.botFrames.gapMax} ms`
  })
  expect(botMeasured!.composerTyping.echoParsedP95).toBeLessThanOrEqual(TYPING_PARSED_P95_BUDGET_MS)
  expect(botMeasured!.composerTyping.p95).toBeLessThanOrEqual(TYPING_DRAWN_P95_60HZ_BUDGET_MS)
  expect(botMeasured!.botFrames.longFrames50).toBeLessThanOrEqual(LONG_FRAMES_BUDGET)
})
