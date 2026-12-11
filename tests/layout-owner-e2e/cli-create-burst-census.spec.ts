// Manual census: main's event-loop delay and typing key-to-parsed time while an outside CLI client
// creates background terminals in another workspace of a large profile. Run it with
// ORCA_LAYOUT_OWNER=main and without, in turn (ORCA_CLI_BURST_CENSUS=1).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { loadavg } from 'node:os'
import path from 'node:path'
import type { ElectronApplication as App, Page } from '@stablyai/playwright-test'
import { RuntimeClient } from '../../src/cli/runtime/client'
import { test, expect } from './helpers/orca-app'
import { TEST_REPO_PATH_FILE } from './global-setup'
import { attachRepoAndOpenTerminal, createRestartSession } from './helpers/orca-restart'
import {
  focusActiveTerminalInput,
  waitForActivePanePtyId,
  waitForActiveTerminalManager,
  execInTerminal
} from './helpers/terminal'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
import {
  summarizeEventLoopDelay,
  waitForEventLoopDelayWindow
} from './helpers/event-loop-delay-report'

const env = process.env
const OUT = env.ORCA_CLI_BURST_OUT ?? path.resolve('cli-create-burst-census')
/** A repo with many git worktrees; each becomes a workspace. */
const FLEET_REPO = env.ORCA_CLI_BURST_FLEET_REPO
/** How many workspaces get a saved terminal tab, as a long-used profile has. */
const SEEDED_TAB_WORKSPACES = Number(env.ORCA_CLI_BURST_TAB_WORKSPACES ?? 0)
const BURST_MS = Number(env.ORCA_CLI_BURST_MS ?? 2_600)
const KEYS = Number(env.ORCA_CLI_BURST_KEYS ?? 20)
/** Renames of the active tab before the burst, for main's net CPU per layout write. */
const RENAMES = Number(env.ORCA_CLI_BURST_RENAMES ?? 0)

declare global {
  // oxlint-disable-next-line typescript-eslint/consistent-type-definitions -- declaration merging requires interface
  interface Window {
    /** Key-to-parsed times this census's probe recorded. */
    __cliBurstKeyProbe?: { pending: number[]; results: number[] }
  }
  var __cliBurstProfileStop: (() => Promise<string>) | undefined
}

test.skip(!env.ORCA_CLI_BURST_CENSUS, 'manual census; set ORCA_CLI_BURST_CENSUS=1')

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]! : 0
}

test('CLI terminal.create burst', async (// oxlint-disable-next-line no-empty-pattern -- owns its launches
{}, testInfo) => {
  test.setTimeout(3_600_000)
  const repoPath = readFileSync(TEST_REPO_PATH_FILE, 'utf8').trim()
  const session = createRestartSession(testInfo, {
    NODE_ENV: 'production',
    ORCA_LAYOUT_SAVE_DIVERGENCE_LOG: '',
    // Off for timing; ORCA_CLI_BURST_ORACLE=1 checks every main cache the burst reads instead.
    ORCA_LAYOUT_CACHE_ORACLE: env.ORCA_CLI_BURST_ORACLE ?? ''
  })
  const layoutOwner = LAYOUT_OWNER_SWITCH_ON ? 'on' : 'off'
  let launched = await session.launch()
  const result: Record<string, unknown> = { layoutOwner, loadStart: loadavg() }
  try {
    let page = launched.page
    const worktreeId = await attachRepoAndOpenTerminal(page, repoPath)
    await waitForSessionReady(page)
    await waitForActiveWorktree(page)
    await waitForActiveTerminalManager(page, 30_000)
    if (FLEET_REPO) {
      await page.evaluate(async (fleet) => {
        const added = await window.api.repos.add({ path: fleet })
        if ('error' in added) {
          throw new Error(added.error)
        }
        await window.__store!.getState().fetchRepos({ runtimeEnvironmentId: null })
        for (
          let i = 0;
          i < 200 && !window.__store!.getState().repos.some((r) => r.id === added.repo.id);
          i++
        ) {
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        const updated = await window.__store!.getState().updateRepo(added.repo.id, {
          externalWorktreeVisibility: 'show'
        })
        if (!updated) {
          throw new Error('fleet repo visibility update failed')
        }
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
            return Object.values(window.__store!.getState().worktreesByRepo).flat().length
          }),
        { timeout: 120_000 }
      )
      .toBeGreaterThanOrEqual(Math.max(2, SEEDED_TAB_WORKSPACES + 1))
    const worktrees = await page.evaluate(() =>
      Object.values(window.__store!.getState().worktreesByRepo)
        .flat()
        .map((w: { id: string }) => w.id)
    )
    const others = worktrees.filter((id) => id !== worktreeId)
    if (SEEDED_TAB_WORKSPACES > 0) {
      const seed0 = Date.now()
      await page.evaluate(
        ({ ids, n }) => {
          const s = window.__store!.getState()
          for (const id of ids.slice(0, n)) {
            s.createTab(id, undefined, undefined, { activate: false })
          }
        },
        { ids: others, n: SEEDED_TAB_WORKSPACES }
      )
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
      result.seedMs = Date.now() - seed0
      await page.waitForTimeout(8_000)
      // Measure a profile loaded from disk, as a long-used one is.
      await session.close(launched.app)
      launched = await session.launch()
      page = launched.page
      await waitForSessionReady(page)
      await page.evaluate((id) => window.__store!.getState().setActiveWorktree(id), worktreeId)
      await waitForActiveTerminalManager(page, 60_000)
    }
    result.workspaces = worktrees.length
    await keepDrawingWhileHidden(launched.app)
    const ptyId = await waitForActivePanePtyId(page, 30_000)
    await execInTerminal(page, ptyId, 'stty -ixon; cat')
    await page.waitForTimeout(1_000)
    await focusActiveTerminalInput(page)
    await page.evaluate(() => {
      const s = window.__store!.getState()
      const manager = window.__paneManagers!.get(s.activeTabId!)!
      const pane = manager.getActivePane?.() ?? manager.getPanes()[0]!
      const probe: { pending: number[]; results: number[] } = { pending: [], results: [] }
      window.addEventListener(
        'keydown',
        (e) => {
          if (e.isTrusted) {
            probe.pending.push(performance.now())
          }
        },
        true
      )
      pane.terminal.onWriteParsed(() => {
        const t0 = probe.pending.shift()
        if (t0 !== undefined) {
          probe.results.push(performance.now() - t0)
        }
      })
      window.__cliBurstKeyProbe = probe
    })
    // Before the burst: its terminals exit later and would bill their exits to the renames.
    if (RENAMES > 0) {
      result.renameMainCpuMs = await renameMainCpu(launched.app, page, RENAMES)
    }
    const client = new RuntimeClient(session.userDataDir, 60_000, null, null)
    const target = others[0]!
    // Warm the client and the target workspace once.
    const warm = await client.call<{ terminal: { handle: string } }>('terminal.create', {
      worktree: `id:${target}`,
      command: 'sleep 25',
      focus: false,
      activate: false,
      presentation: 'background'
    })
    const handles: string[] = [warm.result.terminal.handle]
    await page.waitForTimeout(3_000)
    if (env.ORCA_CLI_BURST_PROFILE) {
      await startMainProfile(launched.app)
    }
    const loopFrom = Date.now()
    let creates = 0
    const createMs: number[] = []
    const burst = (async () => {
      const end = Date.now() + BURST_MS
      while (Date.now() < end) {
        const t0 = Date.now()
        const created = await client.call<{ terminal: { handle: string } }>('terminal.create', {
          worktree: `id:${target}`,
          command: 'sleep 25',
          focus: false,
          activate: false,
          presentation: 'background'
        })
        createMs.push(Date.now() - t0)
        handles.push(created.result.terminal.handle)
        creates++
      }
    })()
    const typing = (async () => {
      const gap = Math.max(40, Math.floor(BURST_MS / KEYS))
      for (let i = 0; i < KEYS; i++) {
        await page.keyboard.press('a')
        await page.waitForTimeout(gap)
      }
    })()
    await Promise.all([burst, typing])
    const loopTo = Date.now()
    await page.waitForTimeout(500)
    await waitForEventLoopDelayWindow(session.userDataDir, loopTo)
    result.loop = summarizeEventLoopDelay(session.userDataDir, 'main', loopFrom, loopTo)
    if (env.ORCA_CLI_BURST_PROFILE) {
      await stopMainProfile(launched.app, env.ORCA_CLI_BURST_PROFILE)
    }
    const keyToParsed = await page.evaluate(() => window.__cliBurstKeyProbe?.results ?? [])
    result.creates = creates
    result.createMs = { p50: percentile(createMs, 0.5), p95: percentile(createMs, 0.95) }
    result.keyToParsed = {
      n: keyToParsed.length,
      p50: +percentile(keyToParsed, 0.5).toFixed(2),
      p95: +percentile(keyToParsed, 0.95).toFixed(2),
      max: +Math.max(0, ...keyToParsed).toFixed(2)
    }
    for (const handle of handles) {
      await client.call('terminal.close', { terminal: handle }).catch(() => undefined)
    }
  } finally {
    result.loadEnd = loadavg()
    mkdirSync(OUT, { recursive: true })
    writeFileSync(
      path.join(OUT, `${env.ORCA_CLI_BURST_TAG ?? 'run'}-${layoutOwner}-${Date.now()}.json`),
      JSON.stringify(result, null, 1)
    )
    console.log(JSON.stringify(result))
    await session.dispose(launched.app)
  }
})

const mainCpuMs = (app: App) =>
  app.evaluate(() => {
    const usage = process.cpuUsage()
    return (usage.user + usage.system) / 1000
  })

/** A sampling CPU profile of main, from now until stopMainProfile. */
async function startMainProfile(app: App): Promise<void> {
  await app.evaluate(async () => {
    const inspector = process.getBuiltinModule('node:inspector')
    const s = new inspector.Session()
    s.connect()
    const post = (method: string, params: Record<string, number> = {}) =>
      new Promise<unknown>((resolve, reject) =>
        s.post(method, params, (error, r) => (error ? reject(error) : resolve(r)))
      )
    await post('Profiler.enable')
    await post('Profiler.setSamplingInterval', { interval: 200 })
    await post('Profiler.start')
    globalThis.__cliBurstProfileStop = async () => {
      const stopped = await post('Profiler.stop')
      s.disconnect()
      return JSON.stringify(
        stopped && typeof stopped === 'object' && 'profile' in stopped ? stopped.profile : null
      )
    }
  })
}

async function stopMainProfile(app: App, savePath: string): Promise<void> {
  const profile = await app.evaluate(async () => {
    const stop = globalThis.__cliBurstProfileStop
    if (!stop) {
      throw new Error('main profiler was not started')
    }
    return stop()
  })
  mkdirSync(path.dirname(savePath), { recursive: true })
  writeFileSync(savePath, profile)
}

/** Main's CPU per rename, net of the same time idle: what a layout write costs after its frame. */
async function renameMainCpu(app: App, page: Page, count: number): Promise<number> {
  const gapMs = 250
  await page.waitForTimeout(3_000)
  const idle0 = await mainCpuMs(app)
  await page.waitForTimeout(count * gapMs)
  const idle = (await mainCpuMs(app)) - idle0
  const profilePath = process.env.ORCA_CLI_BURST_RENAME_PROFILE
  if (profilePath) {
    await startMainProfile(app)
  }
  const busy0 = await mainCpuMs(app)
  for (let i = 0; i < count; i++) {
    await page.evaluate(async (title) => {
      const s = window.__store!.getState()
      await window.api.runtime.call({
        method: 'layout.apply',
        params: {
          command: {
            type: 'renameTab',
            workspace: s.activeWorktreeId,
            tabId: s.activeTabId,
            kind: 'custom',
            title
          }
        }
      })
    }, `burst-rename-${i}`)
    await page.waitForTimeout(gapMs)
  }
  const busy = (await mainCpuMs(app)) - busy0
  if (profilePath) {
    await stopMainProfile(app, profilePath)
  }
  return +((busy - idle) / count).toFixed(2)
}

async function keepDrawingWhileHidden(app: App) {
  await app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.setBackgroundThrottling(false)
    }
  })
}
