import { readFileSync } from 'node:fs'
import type { TestInfo } from '@stablyai/playwright-test'
import { test, expect } from './helpers/orca-app'
import { TEST_REPO_PATH_FILE } from './global-setup'
import { attachRepoAndOpenTerminal, createRestartSession } from './helpers/orca-restart'
import { waitForActiveTerminalManager, waitForPaneCount } from './helpers/terminal'
import { waitForSessionReady } from './helpers/store'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'
import { percentile, timeLayoutAction } from './helpers/layout-action-latency'
import { knownSwitchOnFailure } from './helpers/layout-owner-known-failure'

// Lane budget: with the main-owned layout path, new tab, split and tab switch keep their median
// within the window path's median plus one frame, and their p95 within a wide noise guard. Both run
// from the same build in this job, launched window, main, main, window, so runner drift cancels out.

/** Launch order: each path sees the runner both early and late. */
const LAUNCH_ORDER: readonly Owner[] = ['window', 'main', 'main', 'window']
const SAMPLES_PER_LAUNCH = 15
const WARMUP = 3
const FRAME_MS = 16
/** A p95 is two or three samples; a couple of noisy runner ticks move it by 20+ ms. */
const P95_NOISE_GUARD_MS = 50
const BUDGETED = ['newTab', 'split', 'tabSwitch'] as const
type Budgeted = (typeof BUDGETED)[number]
type Owner = 'window' | 'main'
type Samples = Record<Budgeted, number[]>

/** Over budget with the main path, where measured: on the lane's Linux runner split's median is
 *  ~38 ms over the window path's, as it waits for main's answering frame (census, Performance). */
const KNOWN_OVER_BUDGET: Partial<Record<NodeJS.Platform, Partial<Record<Budgeted, string>>>> = {
  linux: { split: 'Performance: split' }
}

test.describe.configure({ mode: 'serial' })

const measured: Record<Owner, Samples> = {
  window: { newTab: [], split: [], tabSwitch: [] },
  main: { newTab: [], split: [], tabSwitch: [] }
}

async function measure(testInfo: TestInfo, owner: Owner, into: Samples): Promise<void> {
  const repoPath = readFileSync(TEST_REPO_PATH_FILE, 'utf8').trim()
  // Production: development turns on per-frame layout checks that release builds skip.
  const session = createRestartSession(testInfo, {
    NODE_ENV: 'production',
    ORCA_LAYOUT_OWNER: owner,
    // The lane logs window-save drift only on the main path; keep both paths doing the same work.
    ORCA_LAYOUT_SAVE_DIVERGENCE_LOG: ''
  })
  const { app, page } = await session.launch()
  try {
    const worktreeId = await attachRepoAndOpenTerminal(page, repoPath)
    await waitForSessionReady(page)
    await waitForActiveTerminalManager(page, 30_000)
    await waitForPaneCount(page, 1, 30_000)
    // Keep a hidden window drawing where the platform allows; time the committed change where not.
    await app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.setBackgroundThrottling(false)
      }
    })
    const frameMs = await page.evaluate(async () => {
      const t0 = performance.now()
      for (let i = 0; i < 5; i++) {
        await new Promise((resolve) => requestAnimationFrame(resolve))
      }
      return (performance.now() - t0) / 5
    })
    const options = { drawn: frameMs < 100 }
    for (let i = 0; i < WARMUP + SAMPLES_PER_LAUNCH; i++) {
      const newTab = await timeLayoutAction(page, 'newTab', null, options)
      await page.keyboard.press('Escape')
      // Untimed settles, as the census has: the new tab's pane mounts before it is split.
      await waitForPaneCount(page, 1, 30_000)
      await page.waitForTimeout(150)
      const split = await timeLayoutAction(page, 'split', null, options)
      await page.waitForTimeout(150)
      await timeLayoutAction(page, 'closePane', null, options)
      const tabIds = await page.evaluate(
        (id) =>
          (window.__store!.getState().tabsByWorktree[id] ?? [])
            .map((tab: { id: string }) => tab.id)
            .slice(0, 2),
        worktreeId
      )
      const tabSwitch = await timeLayoutAction(page, 'tabSwitch', { ids: tabIds }, options)
      // Keep the tab count bounded: close the tab this round made.
      await page.evaluate((id) => {
        const s = window.__store!.getState()
        const tabs = s.tabsByWorktree[id] ?? []
        if (tabs.length > 2) {
          s.closeTab(tabs.at(-1)!.id)
        }
      }, worktreeId)
      await page.waitForTimeout(150)
      if (i >= WARMUP) {
        into.newTab.push(newTab)
        into.split.push(split)
        into.tabSwitch.push(tabSwitch)
      }
    }
  } finally {
    await session.dispose(app)
  }
}

const at = (samples: number[], p: number): number => +percentile(samples, p).toFixed(1)

test.beforeAll(
  async (
    // oxlint-disable-next-line no-empty-pattern -- owns its launches
    {},
    testInfo
  ) => {
    test.skip(!LAYOUT_OWNER_SWITCH_ON, 'the budget runs in the switch-on lane')
    test.setTimeout(600_000)
    for (const owner of LAUNCH_ORDER) {
      await measure(testInfo, owner, measured[owner])
    }
    const report = Object.fromEntries(
      BUDGETED.map((action) => [
        action,
        Object.fromEntries(
          (['window', 'main'] as const).map((owner) => [
            owner,
            { p50: at(measured[owner][action], 50), p95: at(measured[owner][action], 95) }
          ])
        )
      ])
    )
    console.log(`layout-latency ${process.platform} ${JSON.stringify(report)}`)
  }
)

for (const action of BUDGETED) {
  test(`${action} stays within the window path's median plus a frame`, (// oxlint-disable-next-line no-empty-pattern -- reads the shared measurement
  {}, testInfo) => {
    test.skip(!LAYOUT_OWNER_SWITCH_ON, 'the budget runs in the switch-on lane')
    const known = KNOWN_OVER_BUDGET[process.platform]?.[action]
    if (known) {
      knownSwitchOnFailure(known)
    }
    const windowPath = measured.window[action]
    const mainPath = measured.main[action]
    const perPath = LAUNCH_ORDER.filter((owner) => owner === 'main').length * SAMPLES_PER_LAUNCH
    expect(mainPath).toHaveLength(perPath)
    testInfo.annotations.push({
      type: 'layout-latency',
      description: `p50 main ${at(mainPath, 50)} / window ${at(windowPath, 50)} ms; p95 main ${at(mainPath, 95)} / window ${at(windowPath, 95)} ms`
    })
    expect(at(mainPath, 50), `${action} median vs the window path's`).toBeLessThan(
      at(windowPath, 50) + FRAME_MS
    )
    expect(at(mainPath, 95), `${action} p95 vs the window path's`).toBeLessThan(
      at(windowPath, 95) + P95_NOISE_GUARD_MS
    )
  })
}
