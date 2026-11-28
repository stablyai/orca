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

// Lane budget: with the main-owned layout path, new tab, split and tab switch keep their p95 within
// the window path's p95 plus one frame. Both run from the same build in this job, launches
// alternating, so runner speed cancels out.

const LAUNCHES_PER_OWNER = 2
const SAMPLES_PER_LAUNCH = 10
const WARMUP = 3
const FRAME_MS = 16
const BUDGETED = ['newTab', 'split', 'tabSwitch'] as const
type Budgeted = (typeof BUDGETED)[number]
type Owner = 'window' | 'main'
type Samples = Record<Budgeted, number[]>

/** Over budget with the main path: both wait for main's answering frame (census, Performance). */
const KNOWN_OVER_BUDGET: Partial<Record<Budgeted, string>> = {
  newTab: 'Performance: new tab',
  split: 'Performance: split'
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
    ORCA_LAYOUT_OWNER: owner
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
      const split = await timeLayoutAction(page, 'split', null, options)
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

const p95 = (samples: number[]): number => +percentile(samples, 95).toFixed(1)

test.beforeAll(
  async (
    // oxlint-disable-next-line no-empty-pattern -- owns its launches
    {},
    testInfo
  ) => {
    test.skip(!LAYOUT_OWNER_SWITCH_ON, 'the budget runs in the switch-on lane')
    test.setTimeout(600_000)
    for (let round = 0; round < LAUNCHES_PER_OWNER; round++) {
      await measure(testInfo, 'window', measured.window)
      await measure(testInfo, 'main', measured.main)
    }
    const report = Object.fromEntries(
      BUDGETED.map((action) => [
        action,
        { window: p95(measured.window[action]), main: p95(measured.main[action]) }
      ])
    )
    console.log(`layout-latency-p95 ${process.platform} ${JSON.stringify(report)}`)
  }
)

for (const action of BUDGETED) {
  test(`${action} p95 stays within the window path's p95 plus a frame`, (// oxlint-disable-next-line no-empty-pattern -- reads the shared measurement
  {}, testInfo) => {
    test.skip(!LAYOUT_OWNER_SWITCH_ON, 'the budget runs in the switch-on lane')
    const known = KNOWN_OVER_BUDGET[action]
    if (known) {
      knownSwitchOnFailure(known)
    }
    const windowPath = p95(measured.window[action])
    const mainPath = p95(measured.main[action])
    testInfo.annotations.push({
      type: 'layout-latency-p95',
      description: `main ${mainPath} ms, window ${windowPath} ms`
    })
    expect(measured.main[action]).toHaveLength(LAUNCHES_PER_OWNER * SAMPLES_PER_LAUNCH)
    expect(mainPath, `${action} p95 vs ${windowPath} ms on the window path`).toBeLessThan(
      windowPath + FRAME_MS
    )
  })
}
