// On-vs-off latency census for the layout owner: input-to-drawn time per layout action, main's
// event-loop delay, and relaunch time, written as JSON. Manual: run it with ORCA_LAYOUT_OWNER=main and without,
// in turn (ORCA_LAYOUT_LATENCY_CENSUS=1); the lane runs layout-latency-budget.spec.ts instead.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { loadavg } from 'node:os'
import path from 'node:path'
import { test, expect } from './helpers/orca-app'
import { TEST_REPO_PATH_FILE } from './global-setup'
import { attachRepoAndOpenTerminal, createRestartSession } from './helpers/orca-restart'
import { waitForActiveTerminalManager, waitForPaneCount } from './helpers/terminal'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
import { timeLayoutAction as timed } from './helpers/layout-action-latency'
import {
  summarizeEventLoopDelay,
  waitForEventLoopDelayWindow
} from './helpers/event-loop-delay-report'

const env = process.env
const OUT = env.ORCA_LAYOUT_LATENCY_OUT ?? path.resolve('layout-latency-census')
const SAMPLES = Number(env.ORCA_LAYOUT_LATENCY_SAMPLES ?? 13)
const WARMUP = 3
/** Production by default: development turns on per-frame checks that release builds skip. */
const NODE_ENV = env.ORCA_LAYOUT_LATENCY_NODE_ENV ?? 'production'
const RELAUNCHES = Number(env.ORCA_LAYOUT_LATENCY_RELAUNCHES ?? 10)
/** A repo with many git worktrees, for the long-used-profile case; each becomes a workspace. */
const FLEET_REPO = env.ORCA_LAYOUT_LATENCY_FLEET_REPO
/** How many workspaces get a saved terminal tab, as a long-used profile has. */
const SEEDED_TAB_WORKSPACES = Number(env.ORCA_LAYOUT_LATENCY_TAB_WORKSPACES ?? 0)

test.skip(!env.ORCA_LAYOUT_LATENCY_CENSUS, 'manual census; set ORCA_LAYOUT_LATENCY_CENSUS=1')

test('layout latency per action', async (// oxlint-disable-next-line no-empty-pattern -- owns its launches
{}, testInfo) => {
  test.setTimeout(3_600_000)
  const repoPath = readFileSync(TEST_REPO_PATH_FILE, 'utf8').trim()
  const session = createRestartSession(testInfo, {
    NODE_ENV,
    // The lane logs window-save drift only on the main path; keep both paths doing the same work.
    ORCA_LAYOUT_SAVE_DIVERGENCE_LOG: ''
  })
  const layoutOwner = LAYOUT_OWNER_SWITCH_ON ? 'on' : 'off'
  const samples: Record<string, number[]> = {}
  let launchMs = 0
  let worktreeCount = 0
  let seedMs = 0
  let seededAfterRelaunch = 0
  let loop: unknown = null
  const errors = new Set<string>()
  const loadStart = loadavg()
  const t = Date.now()
  let launched = await session.launch()
  try {
    const worktreeId = await attachRepoAndOpenTerminal(launched.page, repoPath)
    launchMs = Date.now() - t
    let page = launched.page
    await waitForSessionReady(page)
    await waitForActiveWorktree(page)
    await waitForActiveTerminalManager(page, 30_000)
    await waitForPaneCount(page, 1, 30_000)
    if (FLEET_REPO) {
      await page.evaluate(async (fleet) => {
        const added = await window.api.repos.add({ path: fleet })
        if ('error' in added) {
          throw new Error(added.error)
        }
        await window.__store!.getState().fetchRepos({ runtimeEnvironmentId: null })
        await window.__store!.getState().updateRepo(added.repo.id, {
          externalWorktreeVisibility: 'show'
        })
      }, FLEET_REPO)
    }
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const s = window.__store!.getState()
            for (const repo of s.repos) {
              await s.fetchWorktrees(repo.id)
            }
            const all = Object.values(window.__store!.getState().worktreesByRepo).flat()
            return all.length
          }),
        { timeout: 60_000 }
      )
      .toBeGreaterThanOrEqual(Math.max(2, SEEDED_TAB_WORKSPACES + 1))
    const worktrees = await page.evaluate(() =>
      Object.values(window.__store!.getState().worktreesByRepo)
        .flat()
        .map((w: { id: string }) => w.id)
    )
    if (SEEDED_TAB_WORKSPACES > 0) {
      // Give many workspaces a saved terminal tab, as a long-used profile has.
      await page.evaluate(
        ({ ids, n }) => {
          const s = window.__store!.getState()
          for (const id of ids.slice(0, n)) {
            s.createTab(id, undefined, undefined, { activate: false })
          }
        },
        { ids: worktrees.filter((id) => id !== worktreeId), n: SEEDED_TAB_WORKSPACES }
      )
      // Until every seeded tab is in the store, then let main's writes settle.
      const seed0 = Date.now()
      await expect
        .poll(
          () =>
            page.evaluate(
              () =>
                Object.values(window.__store!.getState().tabsByWorktree).filter(
                  (tabs) => (tabs?.length ?? 0) > 0
                ).length
            ),
          { timeout: 600_000 }
        )
        .toBeGreaterThanOrEqual(SEEDED_TAB_WORKSPACES)
      // Main has committed every seeded create once a later command round-trips (it applies them in order).
      await page.evaluate(async () => {
        const s = window.__store!.getState()
        await window.api.runtime.call({
          method: 'layout.apply',
          params: {
            command: {
              type: 'renameTab',
              workspace: s.activeWorktreeId,
              tabId: s.activeTabId,
              kind: 'custom',
              title: null
            }
          }
        })
      })
      seedMs = Date.now() - seed0
      await page.waitForTimeout(5_000)
      // Measure a profile loaded from disk, as a long-used one is (not one built live this run).
      await session.close(launched.app)
      launched = await session.launch()
      page = launched.page
      await waitForSessionReady(page)
      await page.evaluate((id) => window.__store!.getState().setActiveWorktree(id), worktreeId)
      await waitForActiveTerminalManager(page, 60_000)
      seededAfterRelaunch = await page.evaluate(
        () =>
          Object.values(window.__store!.getState().tabsByWorktree).filter(
            (tabs) => (tabs?.length ?? 0) > 0
          ).length
      )
    }
    worktreeCount = worktrees.length
    const other = worktrees.find((id) => id !== worktreeId)!
    // Two tabs in the measured workspace, and one in the other workspace for switches.
    await page.getByRole('button', { name: 'New tab' }).click({ force: true })
    await page
      .getByRole('button', { name: /New Terminal/i })
      .first()
      .click()
    await expect
      .poll(() =>
        page.evaluate(
          (id) => window.__store!.getState().tabsByWorktree[id]?.length ?? 0,
          worktreeId
        )
      )
      .toBeGreaterThanOrEqual(2)
    // Plain text opens in the code editor (markdown opens in the rich editor).
    const file = path.join(repoPath, 'latency-open.txt')
    const firstLine = 'latency open probe'
    writeFileSync(file, `${firstLine}\n`)
    // Give the other workspace a drawn terminal once, so switching into it shows one.
    await page.evaluate((id) => window.__store!.getState().setActiveWorktree(id), other)
    await page.evaluate((id) => {
      const s = window.__store!.getState()
      if (!(s.tabsByWorktree[id] ?? []).length) {
        s.createTab(id)
      }
    }, other)
    await expect
      .poll(() => page.evaluate(() => document.querySelectorAll('.xterm').length), {
        timeout: 30_000
      })
      .toBeGreaterThan(0)
    await page.evaluate((id) => window.__store!.getState().setActiveWorktree(id), worktreeId)
    await page.waitForTimeout(500)
    const record = (name: string, ms: number, at: number) => {
      if (at >= WARMUP) {
        ;(samples[name] ??= []).push(+ms.toFixed(2))
      }
    }
    // Optional CPU profile of main over the timed actions (ORCA_LAYOUT_LATENCY_PROFILE: output path).
    if (env.ORCA_LAYOUT_LATENCY_PROFILE) {
      await launched.app.evaluate(async () => {
        const inspector = process.getBuiltinModule('node:inspector')
        const session = new inspector.Session()
        session.connect()
        const post = (method: string, params: object = {}) =>
          new Promise<unknown>((resolve, reject) =>
            session.post(method, params, (error, result) =>
              error ? reject(error) : resolve(result)
            )
          )
        await post('Profiler.enable')
        await post('Profiler.start')
        const stop = async (): Promise<string> => {
          const stopped = await post('Profiler.stop')
          const profile =
            stopped && typeof stopped === 'object' && 'profile' in stopped ? stopped.profile : null
          return JSON.stringify(profile)
        }
        Object.assign(globalThis, { __layoutLatencyProfileStop: stop })
      })
    }
    const rendererProfiler = env.ORCA_LAYOUT_LATENCY_RENDERER_PROFILE
      ? await page.context().newCDPSession(page)
      : null
    await rendererProfiler?.send('Profiler.enable')
    await rendererProfiler?.send('Profiler.start')
    // Main's event-loop delay over the timed actions, from the app's own e2e probe.
    const loopFrom = Date.now()
    for (let i = 0; i < SAMPLES; i++) {
      record('newTab', await timed(page, 'newTab', null), i)
      await page.keyboard.press('Escape').catch(() => {})
      record('split', await timed(page, 'split', null), i)
      await page.waitForTimeout(150)
      record('closePane', await timed(page, 'closePane', null), i)
      const tabIds = await page.evaluate(
        (id) =>
          (window.__store!.getState().tabsByWorktree[id] ?? [])
            .map((tab: { id: string }) => tab.id)
            .slice(0, 2),
        worktreeId
      )
      record('tabSwitch', await timed(page, 'tabSwitch', { ids: tabIds }), i)
      record(
        'reorder',
        await timed(page, 'reorder', null).catch((e: Error) => {
          errors.add(String(e.message).slice(0, 200))
          return Number.NaN
        }),
        i
      )
      record('rename', await timed(page, 'rename', null), i)
      record(
        'openFile',
        await timed(page, 'openFile', { filePath: file, firstLine }).catch((e: Error) => {
          errors.add(String(e.message).slice(0, 200))
          return Number.NaN
        }),
        i
      )
      await page.evaluate((filePath) => {
        const s = window.__store!.getState()
        for (const f of s.openFiles.filter((f: { filePath: string }) => f.filePath === filePath)) {
          s.closeFile(f.id)
        }
      }, file)
      await page.evaluate((id) => window.__store!.getState().setActiveWorktree(id), worktreeId)
      await page.waitForTimeout(100)
      // Workspace switch away and back; time the switch into a workspace with a drawn terminal.
      record(
        'workspaceSwitch',
        await timed(page, 'workspaceSwitch', { ids: [worktreeId, other] }).catch((e: Error) => {
          errors.add(String(e.message).slice(0, 200))
          return Number.NaN
        }),
        i
      )
      await page.evaluate((id) => window.__store!.getState().setActiveWorktree(id), worktreeId)
      await page.waitForTimeout(150)
      // Keep the tab count bounded: close the tab newTab made.
      await page.evaluate((id) => {
        const s = window.__store!.getState()
        const tabs = s.tabsByWorktree[id] ?? []
        if (tabs.length > 3) {
          s.closeTab?.(tabs.at(-1)!.id)
        }
      }, worktreeId)
      await page.waitForTimeout(150)
    }
    const loopTo = Date.now()
    if (env.ORCA_LAYOUT_LATENCY_PROFILE) {
      const profile = await launched.app.evaluate(async () => {
        const stop: unknown = Reflect.get(globalThis, '__layoutLatencyProfileStop')
        if (typeof stop !== 'function') {
          throw new Error('main profiler was not started')
        }
        return String(await stop())
      })
      writeFileSync(env.ORCA_LAYOUT_LATENCY_PROFILE, profile)
    }
    if (rendererProfiler) {
      const { profile } = await rendererProfiler.send('Profiler.stop')
      writeFileSync(env.ORCA_LAYOUT_LATENCY_RENDERER_PROFILE!, JSON.stringify(profile))
    }
    await waitForEventLoopDelayWindow(session.userDataDir, loopTo)
    loop = summarizeEventLoopDelay(session.userDataDir, 'main', loopFrom, loopTo)
    // Relaunch: time from launch to a drawn restored terminal; the first relaunch is a warm-up.
    for (let i = 0; i <= RELAUNCHES; i++) {
      await session.close(launched.app)
      const r0 = Date.now()
      launched = await session.launch()
      await waitForSessionReady(launched.page)
      await expect
        .poll(
          () =>
            // The active terminal on screen, then one more frame so it is drawn.
            launched.page.evaluate(async () => {
              const s = window.__store?.getState()
              const pane = window.__paneManagers?.get(s?.activeTabId ?? '')?.getPanes()[0]
              if (!pane || pane.container.offsetParent === null) {
                return false
              }
              await new Promise((resolve) => requestAnimationFrame(resolve))
              return true
            }),
          { timeout: 60_000, intervals: [16] }
        )
        .toBe(true)
      if (i > 0) {
        ;(samples.relaunch ??= []).push(Date.now() - r0)
      }
    }
  } finally {
    mkdirSync(OUT, { recursive: true })
    const file = path.join(
      OUT,
      `${env.ORCA_LAYOUT_LATENCY_TAG ?? 'run'}-${layoutOwner}-${Date.now()}.json`
    )
    writeFileSync(
      file,
      JSON.stringify(
        {
          layoutOwner,
          workspaces: worktreeCount,
          seededTabWorkspaces: SEEDED_TAB_WORKSPACES,
          nodeEnv: NODE_ENV,
          launchMs,
          seedMs,
          seededAfterRelaunch,
          loop,
          loadStart,
          loadEnd: loadavg(),
          samples,
          errors: [...errors]
        },
        null,
        1
      )
    )
    await session.dispose(launched.app)
  }
})
