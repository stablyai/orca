import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import { expect, test } from './helpers/orca-app'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
import { createRestartSession } from './helpers/orca-restart'
import { waitForSessionReady } from './helpers/store'
import {
  buildFillThenCatCommand,
  buildStormOutputCommand,
  measureTypingLatency,
  medianMainLag,
  startFrameMonitor,
  startMainEventLoopMonitor,
  stopFrameMonitor,
  stopMainEventLoopMonitor,
  type FrameMonitorSummary,
  type MainLagSummary,
  type TypingLatencySummary
} from './helpers/multi-window-latency-probe'
import { sampleProcessMemory, type MemorySnapshot } from './helpers/multi-window-memory-probe'

// Multi-window P9 CI performance budgets (Linux Xvfb 60 Hz):
// - Pop-out renderer footprint <= 200 MB with 1 terminal
// - Whole-app increment per window <= 300 MB
// - Warm pop-out reopen median (3 samples) <= 2000 ms CI guard (~1.3x measured CI medians of 1381-1513 ms)
// - Typing echo-parsed p95 <= 16 ms and drawn p95 <= 25 ms (60 Hz frame + 8 ms) while primary streams 1 MB/s
// - Main event-loop lag p95 with 3 settled windows <= single-window p95 + 5 ms (4 s settle after popoutC open; window-open lag is covered by the boot-lag p99 guard below)
// - Main event-loop boot lag p99 median (3 warm reopens) <= 85 ms CI guard (~1.4x measured CI medians of 57-61 ms)
// - 0 long frames (> 50 ms) in a pop-out while the primary streams 1 MB/s
// - Tab pop-out warm open median <= 2000 ms CI guard (1.0 s desktop target) and boot lag p99 <= 85 ms CI guard

const POPOUT_RENDERER_FOOTPRINT_BUDGET_MB = 200
const APP_INCREMENT_PER_WINDOW_BUDGET_MB = 300
const WARM_OPEN_CI_GUARD_MS = 2000
const TYPING_PARSED_P95_BUDGET_MS = 16
const TYPING_DRAWN_P95_60HZ_BUDGET_MS = 25
const MAIN_LAG_P95_DELTA_BUDGET_MS = 5
const MAIN_BOOT_LAG_P99_CI_GUARD_MS = 85
const LONG_FRAMES_BUDGET = 0

const WARM_REOPEN_SAMPLES = 3
const STREAM_LAG_WINDOWS = 3
const STREAM_LAG_WINDOW_MS = 3_000
const STREAM_BYTES_PER_SECOND = 1_000_000
const SCROLLBACK_ROWS = 5000
const TYPING_KEY_COUNT = 60

type BudgetMeasurement = {
  readonly baselineMem: MemorySnapshot
  readonly twoWindowMem: MemorySnapshot
  readonly popoutRendererFootprintMb: number
  readonly popoutRendererPssMb: number
  readonly popoutRendererRssMb: number
  readonly appIncrementMb: number
  readonly coldOpenMs: number
  readonly warmOpenSamplesMs: readonly number[]
  readonly warmOpenMedianMs: number
  readonly thirdWindowOpenMs: number
  readonly tabWarmOpenSamplesMs: readonly number[]
  readonly tabWarmOpenMedianMs: number
  readonly tabBootLagSamples: readonly MainLagSummary[]
  readonly tabBootLagP99MedianMs: number
  readonly singleWindowLag: MainLagSummary
  readonly bootLagSamples: readonly MainLagSummary[]
  readonly bootLagP99MedianMs: number
  readonly multiWindowLag: MainLagSummary
  readonly popoutFrames: FrameMonitorSummary
  readonly typing: TypingLatencySummary
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : Math.round(((sorted[mid - 1]! + sorted[mid]!) / 2) * 10) / 10
}

test.describe.configure({ mode: 'serial' })

let measured: BudgetMeasurement | null = null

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

async function mountShellTerminal(
  page: Page,
  worktreeId: string,
  command?: string
): Promise<string> {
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

  if (command) {
    await page.evaluate(
      ({ id, cmd }) => {
        window.api.pty.write(id, `${cmd}\r`, 'driving')
      },
      { id: ptyId!, cmd: command }
    )
  }
  return ptyId!
}

async function waitForTerminalBufferRows(page: Page, minRows: number): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const managers = window.__paneManagers ? [...window.__paneManagers.values()] : []
          let maxRows = 0
          for (const manager of managers) {
            for (const pane of manager.getPanes()) {
              const rows = pane.terminal?.buffer?.active?.length ?? 0
              if (rows > maxRows) {
                maxRows = rows
              }
            }
          }
          return maxRows
        }),
      { timeout: 30_000, message: `Terminal buffer never reached ${minRows} rows` }
    )
    .toBeGreaterThanOrEqual(minRows)
}

type PopoutClaimTarget =
  | { readonly kind: 'workspace'; readonly hostId: 'local'; readonly workspaceKey: string }
  | {
      readonly kind: 'tab'
      readonly hostId: 'local'
      readonly workspaceKey: string
      readonly tabId: string
    }

async function openPopoutAndMeasure(
  app: ElectronApplication,
  mainPage: Page,
  claimItem: PopoutClaimTarget
): Promise<{ windowKey: string; page: Page; openMs: number; bootMarks: Record<string, number> }> {
  const claimResult = await mainPage.evaluate(async (item) => {
    const response = await window.api.runtime.call({
      method: 'window.claim',
      params: {
        item,
        target: 'new-window',
        cause: 'user',
        select: true
      }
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
      `window.claim failed for ${JSON.stringify(claimItem)}: ${JSON.stringify(claimResult)}`
    )
  }
  const windowKey = claimResult.windowKey
  const popoutPage = await findPageByWindowKey(app, windowKey)
  await popoutPage.waitForLoadState('domcontentloaded')

  let firstFrameAt: number | null = null
  await expect
    .poll(
      async () => {
        firstFrameAt = await popoutPage
          .evaluate(() =>
            typeof window.__mwFirstTerminalFrame === 'number' ? window.__mwFirstTerminalFrame : null
          )
          .catch(() => null)
        return firstFrameAt
      },
      { timeout: 30_000, message: `Pop-out "${windowKey}" never painted its first terminal frame` }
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
  const rawMarks = await popoutPage
    .evaluate(() => window.__mwBootMarks ?? {})
    .catch((): Record<string, number> => ({}))
  const bootMarks = Object.fromEntries(
    Object.entries(rawMarks).map(([k, v]) => [k, Math.round(v - createdAt)])
  )
  return {
    windowKey,
    page: popoutPage,
    openMs: Math.round(firstFrameAt! - createdAt),
    bootMarks
  }
}

async function closeWindowByKey(app: ElectronApplication, windowKey: string): Promise<void> {
  await app.evaluate(async ({ BrowserWindow }, targetKey) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) {
        continue
      }
      const key = await win.webContents
        .executeJavaScript('window.api?.ownership?.windowKey ?? "main"')
        .catch(() => null)
      if (key === targetKey) {
        win.close()
        return
      }
    }
  }, windowKey)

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
      { timeout: 15_000, message: `Window "${windowKey}" did not close` }
    )
    .toBe(false)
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

test.beforeAll(
  async (
    // oxlint-disable-next-line no-empty-pattern -- owns its single production measurement launch
    {},
    testInfo
  ) => {
    test.skip(!LAYOUT_OWNER_SWITCH_ON, 'multi-window budgets run in the switch-on lane')
    // Runs baseline memory, cold+warm pop-outs, streaming lag, frame monitor, and typing latency in one app launch.
    test.setTimeout(300_000)

    const wsRoot = mkdtempSync(path.join(os.tmpdir(), 'orca-mw-budgets-'))
    const folders = ['ws-a', 'ws-b', 'ws-c'].map((name) => {
      const dir = path.join(wsRoot, name)
      mkdirSync(dir, { recursive: true })
      writeFileSync(path.join(dir, 'README.md'), `# ${name}\n`)
      return dir
    })

    // Isolated Linux CI Xvfb needs mapped inactive windows so Chromium drives 60 Hz compositor rAF instead of the 1 Hz hidden timer.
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
      ORCA_LAYOUT_CACHE_ORACLE: ''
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
            const firstFrameProbeScript = `(() => {
              const marks = { domReady: performance.timeOrigin + performance.now() };
              window.__mwBootMarks = marks;
              const check = () => {
                if (!marks.store && window.__store) marks.store = performance.timeOrigin + performance.now();
                if (!marks.sessionReady && window.__store?.getState?.()?.workspaceSessionReady) {
                  marks.sessionReady = performance.timeOrigin + performance.now();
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
      app = launched.app
      const mainPage = launched.page
      await waitForSessionReady(mainPage)

      await mainPage.evaluate(async (dirs) => {
        for (const dir of dirs) {
          const added = await window.api.repos.add({ path: dir, kind: 'folder' })
          if ('error' in added) {
            throw new Error(added.error)
          }
        }
        await window.__store!.getState().fetchRepos({ runtimeEnvironmentId: null })
      }, folders)

      let workspaceIds: string[] = []
      await expect
        .poll(
          async () => {
            workspaceIds = await mainPage.evaluate(async (dirs) => {
              const response = await window.api.runtime.call({
                method: 'worktree.list',
                params: { limit: 50 }
              })
              const rawResult =
                response && typeof response === 'object' && 'result' in response
                  ? response.result
                  : null
              const rawWorktrees =
                rawResult &&
                typeof rawResult === 'object' &&
                'worktrees' in rawResult &&
                Array.isArray(rawResult.worktrees)
                  ? rawResult.worktrees
                  : []
              const worktrees = rawWorktrees.filter(
                (entry): entry is { id: string; path: string } =>
                  Boolean(
                    entry &&
                    typeof entry === 'object' &&
                    'id' in entry &&
                    'path' in entry &&
                    typeof entry.id === 'string' &&
                    typeof entry.path === 'string'
                  )
              )
              return dirs
                .map((dir) => worktrees.find((wt) => wt.path === dir)?.id ?? '')
                .filter(Boolean)
            }, folders)
            return workspaceIds.length
          },
          { timeout: 30_000, message: 'Folder workspaces did not surface in worktree.list' }
        )
        .toBe(3)

      const [wsA, wsB, wsC] = workspaceIds
      if (!wsA || !wsB || !wsC) {
        throw new Error(`Expected 3 workspace ids, got ${JSON.stringify(workspaceIds)}`)
      }

      await mountShellTerminal(mainPage, wsB, buildFillThenCatCommand(SCROLLBACK_ROWS))
      await waitForTerminalBufferRows(mainPage, 1000)

      await mountShellTerminal(mainPage, wsC, buildFillThenCatCommand(SCROLLBACK_ROWS))
      await waitForTerminalBufferRows(mainPage, 1000)

      const ptyA = await mountShellTerminal(mainPage, wsA)
      await pauseMeasurementWindow(5_000)

      // 1) Clean idle 1-window memory baseline before any streaming storm runs.
      const baselineMem = await sampleProcessMemory(app)

      // 2) Cold pop-out (ws-b) + clean idle 2-window memory footprint & whole-app increment.
      const wsBClaim: PopoutClaimTarget = { kind: 'workspace', hostId: 'local', workspaceKey: wsB }
      const wsCClaim: PopoutClaimTarget = { kind: 'workspace', hostId: 'local', workspaceKey: wsC }
      const coldPopoutB = await openPopoutAndMeasure(app, mainPage, wsBClaim)
      await pauseMeasurementWindow(5_000)
      const twoWindowMem = await sampleProcessMemory(app)
      const popoutBProc = twoWindowMem.procs.find((proc) =>
        proc.windowKeys.includes(coldPopoutB.windowKey)
      )
      if (!popoutBProc) {
        throw new Error(`Could not locate renderer process for pop-out "${coldPopoutB.windowKey}"`)
      }
      const appIncrementMb =
        Math.round((twoWindowMem.totalPssMb - baselineMem.totalPssMb) * 10) / 10

      // 3) Median of 3 warm reopens of closed pop-out (ws-b) + main event-loop p99 during pop-out boot.
      await closeWindowByKey(app, coldPopoutB.windowKey)
      await pauseMeasurementWindow(1_500)
      const warmOpenSamplesMs: number[] = []
      const warmBootMarksSamples: Record<string, number>[] = []
      const bootLagSamples: MainLagSummary[] = []
      let popoutB: Awaited<ReturnType<typeof openPopoutAndMeasure>> | null = null
      for (let sample = 0; sample < WARM_REOPEN_SAMPLES; sample += 1) {
        await startMainEventLoopMonitor(app)
        const reopened = await openPopoutAndMeasure(app, mainPage, wsBClaim)
        const lag = await stopMainEventLoopMonitor(app)
        warmOpenSamplesMs.push(reopened.openMs)
        warmBootMarksSamples.push(reopened.bootMarks)
        bootLagSamples.push(lag)
        if (sample < WARM_REOPEN_SAMPLES - 1) {
          await closeWindowByKey(app, reopened.windowKey)
          await pauseMeasurementWindow(1_500)
        } else {
          popoutB = reopened
        }
      }
      if (!popoutB) {
        throw new Error('Warm reopen loop produced no active pop-out window')
      }
      const warmOpenMedianMs = median(warmOpenSamplesMs)
      const bootLagP99MedianMs = median(bootLagSamples.map((sample) => sample.p99))

      // 4) Open a 3rd window (ws-c) and let its post-first-paint hydration settle before measuring steady-state lag.
      const popoutC = await openPopoutAndMeasure(app, mainPage, wsCClaim)
      await pauseMeasurementWindow(4_000)

      // 5) 3 windows with primary streaming 1 MB/s: median main lag p95 over 3 windows, pop-out 0 long frames, and typing p95.
      const storm3PidFile = path.join(wsRoot, 'storm-3w.pid')
      await mainPage.evaluate(
        ({ id, cmd }) => {
          window.api.pty.write(id, `${cmd}\r`, 'driving')
        },
        { id: ptyA, cmd: buildStormOutputCommand(STREAM_BYTES_PER_SECOND, 45, storm3PidFile) }
      )
      await pauseMeasurementWindow(2_000)
      await startFrameMonitor(popoutB.page)
      const multiWindowLagSamples: MainLagSummary[] = []
      for (let w = 0; w < STREAM_LAG_WINDOWS; w += 1) {
        await startMainEventLoopMonitor(app)
        await pauseMeasurementWindow(STREAM_LAG_WINDOW_MS)
        multiWindowLagSamples.push(await stopMainEventLoopMonitor(app))
      }
      const popoutFrames = await stopFrameMonitor(popoutB.page)
      const multiWindowLag = medianMainLag(multiWindowLagSamples)

      const typing = await measureTypingLatency(
        app,
        popoutB.page,
        popoutB.windowKey,
        TYPING_KEY_COUNT
      )
      stopStormProcess(storm3PidFile)
      await mainPage.evaluate((id) => {
        window.api.pty.write(id, '\x03', 'driving')
      }, ptyA)

      // 6) Close pop-outs and measure 1-window streaming baseline main-loop lag across the same window count.
      await closeWindowByKey(app, popoutC.windowKey)
      await closeWindowByKey(app, popoutB.windowKey)
      await pauseMeasurementWindow(1_500)

      const storm1PidFile = path.join(wsRoot, 'storm-1w.pid')
      await mainPage.evaluate(
        ({ id, cmd }) => {
          window.api.pty.write(id, `${cmd}\r`, 'driving')
        },
        { id: ptyA, cmd: buildStormOutputCommand(STREAM_BYTES_PER_SECOND, 25, storm1PidFile) }
      )
      await pauseMeasurementWindow(2_000)
      const singleWindowLagSamples: MainLagSummary[] = []
      for (let w = 0; w < STREAM_LAG_WINDOWS; w += 1) {
        await startMainEventLoopMonitor(app)
        await pauseMeasurementWindow(STREAM_LAG_WINDOW_MS)
        singleWindowLagSamples.push(await stopMainEventLoopMonitor(app))
      }
      const singleWindowLag = medianMainLag(singleWindowLagSamples)
      stopStormProcess(storm1PidFile)
      await mainPage.evaluate((id) => {
        window.api.pty.write(id, '\x03', 'driving')
      }, ptyA)

      // 7) Stage 2 tab pop-out: median of 3 warm opens and main boot lag p99 for a popped-out tab.
      const popoutTabId = await mainPage.evaluate((id) => {
        const store = window.__store!.getState()
        store.setActiveView('terminal')
        store.setActiveWorktree(id)
        const created = store.createTab(id, undefined, '/bin/sh')
        store.setActiveTab(created.id)
        return created.id
      }, wsB)
      let popoutTabPtyId: string | null = null
      await expect
        .poll(
          async () => {
            popoutTabPtyId = await mainPage.evaluate((id) => {
              const manager = window.__paneManagers?.get(id)
              const pane = manager?.getActivePane?.() ?? manager?.getPanes?.()[0]
              return pane?.container?.dataset?.ptyId ?? null
            }, popoutTabId)
            return popoutTabPtyId
          },
          { timeout: 30_000, message: `Second terminal tab "${popoutTabId}" never bound a PTY` }
        )
        .not.toBeNull()
      await mainPage.evaluate(
        ({ id, cmd }) => {
          window.api.pty.write(id, `${cmd}\r`, 'driving')
        },
        { id: popoutTabPtyId!, cmd: 'echo tab-popout-budget-ready' }
      )
      await pauseMeasurementWindow(500)
      const popoutUnifiedTabId = await mainPage.evaluate(
        ({ wt, termId }) => {
          const tabs = window.__store?.getState().unifiedTabsByWorktree[wt] ?? []
          return (
            tabs.find((tab) => tab.contentType === 'terminal' && tab.entityId === termId)?.id ??
            termId
          )
        },
        { wt: wsB, termId: popoutTabId }
      )
      const tabClaim: PopoutClaimTarget = {
        kind: 'tab',
        hostId: 'local',
        workspaceKey: wsB,
        tabId: popoutUnifiedTabId
      }
      const tabWarmOpenSamplesMs: number[] = []
      const tabBootLagSamples: MainLagSummary[] = []
      for (let sample = 0; sample < WARM_REOPEN_SAMPLES; sample += 1) {
        await startMainEventLoopMonitor(app)
        const popped = await openPopoutAndMeasure(app, mainPage, tabClaim)
        const lag = await stopMainEventLoopMonitor(app)
        tabWarmOpenSamplesMs.push(popped.openMs)
        tabBootLagSamples.push(lag)
        await closeWindowByKey(app, popped.windowKey)
        await pauseMeasurementWindow(1_000)
      }
      const tabWarmOpenMedianMs = median(tabWarmOpenSamplesMs)
      const tabBootLagP99MedianMs = median(tabBootLagSamples.map((sample) => sample.p99))

      measured = {
        baselineMem,
        twoWindowMem,
        popoutRendererFootprintMb: popoutBProc.privateMb,
        popoutRendererPssMb: popoutBProc.pssMb,
        popoutRendererRssMb: popoutBProc.rssMb,
        appIncrementMb,
        coldOpenMs: coldPopoutB.openMs,
        warmOpenSamplesMs,
        warmOpenMedianMs,
        thirdWindowOpenMs: popoutC.openMs,
        tabWarmOpenSamplesMs,
        tabWarmOpenMedianMs,
        tabBootLagSamples,
        tabBootLagP99MedianMs,
        singleWindowLag,
        bootLagSamples,
        bootLagP99MedianMs,
        multiWindowLag,
        popoutFrames,
        typing
      }

      const summarizeProcs = (snapshot: MemorySnapshot) =>
        snapshot.procs.map((proc) => ({
          type: proc.type,
          win: proc.windowKeys,
          pss: proc.pssMb,
          priv: proc.privateMb
        }))

      console.log(
        `multi-window-budgets ${process.platform} ${JSON.stringify({
          popoutRendererFootprintMb: measured.popoutRendererFootprintMb,
          popoutRendererPssMb: measured.popoutRendererPssMb,
          popoutRendererRssMb: measured.popoutRendererRssMb,
          appIncrementMb: measured.appIncrementMb,
          baselineTotalPssMb: measured.baselineMem.totalPssMb,
          twoWindowTotalPssMb: measured.twoWindowMem.totalPssMb,
          baselineProcs: summarizeProcs(measured.baselineMem),
          twoWindowProcs: summarizeProcs(measured.twoWindowMem),
          coldOpenMs: measured.coldOpenMs,
          coldBootMarks: coldPopoutB.bootMarks,
          warmOpenSamplesMs: measured.warmOpenSamplesMs,
          warmOpenMedianMs: measured.warmOpenMedianMs,
          warmBootMarksSamples,
          thirdWindowOpenMs: measured.thirdWindowOpenMs,
          thirdBootMarks: popoutC.bootMarks,
          tabWarmOpenSamplesMs: measured.tabWarmOpenSamplesMs,
          tabWarmOpenMedianMs: measured.tabWarmOpenMedianMs,
          tabBootLagSamples: measured.tabBootLagSamples,
          tabBootLagP99MedianMs: measured.tabBootLagP99MedianMs,
          singleWindowLag: measured.singleWindowLag,
          singleWindowLagSamples,
          bootLagSamples: measured.bootLagSamples,
          bootLagP99MedianMs: measured.bootLagP99MedianMs,
          multiWindowLag: measured.multiWindowLag,
          multiWindowLagSamples,
          popoutFrames: measured.popoutFrames,
          typing: measured.typing
        })}`
      )
    } finally {
      await session.dispose(app)
      rmSync(wsRoot, { recursive: true, force: true })
    }
  }
)

test(`pop-out renderer footprint stays <= ${POPOUT_RENDERER_FOOTPRINT_BUDGET_MB} MB with 1 terminal`, (// oxlint-disable-next-line no-empty-pattern -- reads shared measurement
{}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'multi-window budgets run in the switch-on lane')
  expect(measured).not.toBeNull()
  testInfo.annotations.push({
    type: 'multi-window-budget',
    description: `popout renderer private=${measured!.popoutRendererFootprintMb} MB, pss=${measured!.popoutRendererPssMb} MB, rss=${measured!.popoutRendererRssMb} MB`
  })
  expect(measured!.popoutRendererFootprintMb).toBeLessThanOrEqual(
    POPOUT_RENDERER_FOOTPRINT_BUDGET_MB
  )
})

test(`whole-app memory increment per pop-out window stays <= ${APP_INCREMENT_PER_WINDOW_BUDGET_MB} MB`, (// oxlint-disable-next-line no-empty-pattern -- reads shared measurement
{}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'multi-window budgets run in the switch-on lane')
  expect(measured).not.toBeNull()
  testInfo.annotations.push({
    type: 'multi-window-budget',
    description: `app increment=${measured!.appIncrementMb} MB (baseline=${measured!.baselineMem.totalPssMb} MB -> 2 windows=${measured!.twoWindowMem.totalPssMb} MB)`
  })
  expect(measured!.appIncrementMb).toBeLessThanOrEqual(APP_INCREMENT_PER_WINDOW_BUDGET_MB)
})

test(`warm pop-out reopen median (${WARM_REOPEN_SAMPLES} samples) stays <= ${WARM_OPEN_CI_GUARD_MS} ms CI guard`, (// oxlint-disable-next-line no-empty-pattern -- reads shared measurement
{}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'multi-window budgets run in the switch-on lane')
  expect(measured).not.toBeNull()
  testInfo.annotations.push({
    type: 'multi-window-budget',
    description: `warmOpenMedian=${measured!.warmOpenMedianMs} ms samples=[${measured!.warmOpenSamplesMs.join(', ')}] (guard=${WARM_OPEN_CI_GUARD_MS} ms, coldOpen=${measured!.coldOpenMs} ms, thirdWindowOpen=${measured!.thirdWindowOpenMs} ms)`
  })
  expect(measured!.warmOpenMedianMs).toBeLessThanOrEqual(WARM_OPEN_CI_GUARD_MS)
})

test(`typing echo-parsed p95 <= ${TYPING_PARSED_P95_BUDGET_MS} ms and drawn p95 <= ${TYPING_DRAWN_P95_60HZ_BUDGET_MS} ms (60 Hz) while another window streams`, (// oxlint-disable-next-line no-empty-pattern -- reads shared measurement
{}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'multi-window budgets run in the switch-on lane')
  expect(measured).not.toBeNull()
  const framePeriodMs = measured!.popoutFrames.gapP50
  testInfo.annotations.push({
    type: 'multi-window-budget',
    description: `typing n=${measured!.typing.count} parsedP95=${measured!.typing.echoParsedP95} ms p50=${measured!.typing.p50} ms drawnP95=${measured!.typing.p95} ms p99=${measured!.typing.p99} ms @ ${Math.round(1000 / Math.max(framePeriodMs, 1))} Hz`
  })
  expect(measured!.typing.count).toBeGreaterThanOrEqual(120)
  expect(measured!.typing.echoParsedP95).toBeLessThanOrEqual(TYPING_PARSED_P95_BUDGET_MS)
  expect(measured!.typing.p50).toBeLessThanOrEqual(TYPING_PARSED_P95_BUDGET_MS)
  expect(measured!.typing.p95).toBeLessThanOrEqual(TYPING_DRAWN_P95_60HZ_BUDGET_MS)
})

test(`main event-loop lag p95 <= single-window + ${MAIN_LAG_P95_DELTA_BUDGET_MS} ms and boot p99 median <= ${MAIN_BOOT_LAG_P99_CI_GUARD_MS} ms CI guard`, (// oxlint-disable-next-line no-empty-pattern -- reads shared measurement
{}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'multi-window budgets run in the switch-on lane')
  expect(measured).not.toBeNull()
  const p99Samples = measured!.bootLagSamples.map((sample) => sample.p99)
  testInfo.annotations.push({
    type: 'multi-window-budget',
    description: `single p95=${measured!.singleWindowLag.p95} ms, 3-window p95=${measured!.multiWindowLag.p95} ms, boot p99 median=${measured!.bootLagP99MedianMs} ms samples=[${p99Samples.join(', ')}] (guard=${MAIN_BOOT_LAG_P99_CI_GUARD_MS} ms)`
  })
  expect(measured!.multiWindowLag.p95).toBeLessThanOrEqual(
    measured!.singleWindowLag.p95 + MAIN_LAG_P95_DELTA_BUDGET_MS
  )
  expect(measured!.bootLagP99MedianMs).toBeLessThanOrEqual(MAIN_BOOT_LAG_P99_CI_GUARD_MS)
})

test(`pop-out draws ${LONG_FRAMES_BUDGET} long frames (> 50 ms) while primary streams`, (// oxlint-disable-next-line no-empty-pattern -- reads shared measurement
{}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'multi-window budgets run in the switch-on lane')
  expect(measured).not.toBeNull()
  testInfo.annotations.push({
    type: 'multi-window-budget',
    description: `frames=${measured!.popoutFrames.frames} longFrames50=${measured!.popoutFrames.longFrames50} gapP50=${measured!.popoutFrames.gapP50} ms gapMax=${measured!.popoutFrames.gapMax} ms longTasks=${measured!.popoutFrames.longTasks}`
  })
  expect(measured!.popoutFrames.frames).toBeGreaterThan(20)
  expect(measured!.popoutFrames.longFrames50).toBe(LONG_FRAMES_BUDGET)
})

test(`tab pop-out warm open median (${WARM_REOPEN_SAMPLES} samples) stays <= ${WARM_OPEN_CI_GUARD_MS} ms and boot lag p99 <= ${MAIN_BOOT_LAG_P99_CI_GUARD_MS} ms`, (// oxlint-disable-next-line no-empty-pattern -- reads shared measurement
{}, testInfo) => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'multi-window budgets run in the switch-on lane')
  expect(measured).not.toBeNull()
  const p99Samples = measured!.tabBootLagSamples.map((sample) => sample.p99)
  testInfo.annotations.push({
    type: 'multi-window-budget',
    description: `tabWarmOpenMedian=${measured!.tabWarmOpenMedianMs} ms samples=[${measured!.tabWarmOpenSamplesMs.join(', ')}] (guard=${WARM_OPEN_CI_GUARD_MS} ms), tabBootLagP99Median=${measured!.tabBootLagP99MedianMs} ms samples=[${p99Samples.join(', ')}] (guard=${MAIN_BOOT_LAG_P99_CI_GUARD_MS} ms)`
  })
  expect(measured!.tabWarmOpenMedianMs).toBeLessThanOrEqual(WARM_OPEN_CI_GUARD_MS)
  expect(measured!.tabBootLagP99MedianMs).toBeLessThanOrEqual(MAIN_BOOT_LAG_P99_CI_GUARD_MS)
})
