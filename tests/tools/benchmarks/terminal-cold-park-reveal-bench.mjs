#!/usr/bin/env node
// Compare confirmed cold-parked reveal with warm retention and parking-off arms; cold cycles leave the target through a spacer worktree, since the last-hidden worktree never parks.
// Shorten delay with ORCA_E2E_TERMINAL_PARKING_DELAY_MS and confirm parking before measurement.
// Report switch→activation, bound PTY, and two-rAF settle (frame proxy, not pixel proof).

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  collectRendererDiagnostics,
  connectToApp,
  installRendererProbe,
  launchDevApp,
  pickFreePort,
  stopDevApp,
  waitForStoreReady
} from '../../../config/scripts/windows-apphang-repro/electron-dev-session.mjs'
import { stopCopyDaemonsConfirmed } from '../../../config/scripts/performance/fleet-gate/fleet-gate-copies.mjs'
import {
  createCompletedOnboardingProfile,
  safeRemoveLocalDirectory
} from '../../../config/scripts/windows-apphang-repro/wsl-workspace-fixture.mjs'
import {
  pollUntil,
  rendererActionTimeoutMs,
  runWithTimeout,
  setupTimeoutMs
} from '../../../config/scripts/windows-apphang-repro/repro-timing.mjs'

const rootDir = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)))
const scenarioTimeoutMs = 300_000

// Short enough that a tab parks within a few seconds of being hidden, long
// enough that the warm arm can reliably reveal before it elapses.
const PARK_DELAY_MS = 1_500
const WARM_REVEAL_AFTER_MS = 300
const COLD_PARK_CONFIRM_TIMEOUT_MS = 15_000
// Neighbor prewarm settles 500 ms after a switch.
const NEIGHBOR_PREWARM_SETTLE_MS = 1_000

function parseArgs() {
  const args = { label: 'run', cycles: 8, scrollbackLines: 0, reportPath: null, keep: false }
  for (const arg of process.argv.slice(2)) {
    if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node tests/tools/benchmarks/terminal-cold-park-reveal-bench.mjs [--label=name] [--cycles=N] [--scrollback-lines=N] [--report=path] [--keep]'
      )
      process.exit(0)
    }
    if (arg === '--keep') {
      args.keep = true
      continue
    }
    const [name, value] = arg.split('=', 2)
    if (name === '--label') {
      args.label = value?.trim() || 'run'
    } else if (name === '--cycles') {
      args.cycles = Math.max(1, Number(value) || 8)
    } else if (name === '--scrollback-lines') {
      args.scrollbackLines = Math.max(0, Number(value) || 0)
    } else if (name === '--report') {
      args.reportPath = value
    }
  }
  return args
}

// Use short ~/.ocpb roots for macOS’s ~104-char Unix socket limit; long tmp paths break daemon startup and snapshot-backed parking.
const shortRoot = path.join(os.homedir(), '.ocpb')

function createShortUserDataDirectory() {
  mkdirSync(shortRoot, { recursive: true })
  const userDataDir = mkdtempSync(path.join(shortRoot, 'ud-'))
  createCompletedOnboardingProfile(userDataDir)
  return userDataDir
}

function git(cwd, ...cmd) {
  execFileSync('git', cmd, { cwd, stdio: 'pipe' })
}

function createLocalRepoFixture() {
  mkdirSync(shortRoot, { recursive: true })
  const baseDir = mkdtempSync(path.join(shortRoot, 'fx-'))
  const repoPath = path.join(baseDir, 'repo')
  mkdirSync(repoPath, { recursive: true })
  git(repoPath, 'init', '--initial-branch=main')
  git(repoPath, 'config', 'user.email', 'bench@orca.local')
  git(repoPath, 'config', 'user.name', 'Orca Bench')
  writeFileSync(path.join(repoPath, 'README.md'), '# cold-park fixture\n')
  git(repoPath, 'add', '.')
  git(repoPath, 'commit', '-m', 'init', '--no-gpg-sign')
  const worktreePaths = []
  for (const name of ['wt-one', 'wt-two', 'wt-three', 'wt-four']) {
    const worktreePath = path.join(baseDir, name)
    git(repoPath, 'worktree', 'add', worktreePath, '-b', name)
    worktreePaths.push(worktreePath)
  }
  return { baseDir, repoPath, worktreePaths }
}

async function setupWorkspaces(page, fixture) {
  return await runWithTimeout(
    'fixture registration in Orca',
    () =>
      page.evaluate(
        async ({ repoPath, importedWorktreePaths }) => {
          const store = window.__store
          if (!store) {
            throw new Error('window.__store is unavailable.')
          }
          await store.getState().fetchSettings?.()
          const addResult = await window.api.repos.add({ path: repoPath, kind: 'git' })
          if ('error' in addResult) {
            throw new Error(addResult.error)
          }
          const owner = store.getState().settings?.activeRuntimeEnvironmentId ?? null
          await store.getState().fetchRepos({ runtimeEnvironmentId: owner })
          const state = store.getState()
          const repo = state.repos.find((c) => c.path === repoPath) ?? addResult.repo
          await state.updateRepo(repo.id, {
            externalWorktreeVisibility: 'show',
            externalWorktreeVisibilityPromptDismissedAt: Date.now(),
            importedExternalWorktreePaths: importedWorktreePaths,
            externalWorktreeInboxBaselinePaths: importedWorktreePaths
          })
          await store.getState().fetchWorktrees(repo.id, { requireAuthoritative: true })
          const nextState = store.getState()
          nextState.setSidebarOpen(true)
          nextState.setGroupBy('none')
          nextState.setSortBy('recent')
          nextState.setShowActiveOnly(false)
          nextState.setActiveView('terminal')
          const worktrees = nextState.worktreesByRepo[repo.id] ?? []
          return {
            repoId: repo.id,
            worktrees: worktrees.map((w) => ({
              id: w.id,
              path: w.path,
              displayName: w.displayName,
              isMainWorktree: w.isMainWorktree
            }))
          }
        },
        { repoPath: fixture.repoPath, importedWorktreePaths: fixture.worktreePaths }
      ),
    setupTimeoutMs
  )
}

async function clickWorktreeCard(page, worktreeId) {
  const rect = await runWithTimeout(
    `locate worktree card ${worktreeId}`,
    () =>
      page.evaluate((id) => {
        const rows = Array.from(document.querySelectorAll('[data-worktree-id]'))
        const row = rows.find((c) => c.getAttribute('data-worktree-id') === id)
        if (!row) {
          return null
        }
        row.scrollIntoView({ block: 'center', inline: 'nearest' })
        const surface = row.querySelector('[data-worktree-card-surface="true"]') ?? row
        const bounds = surface.getBoundingClientRect()
        if (bounds.width <= 0 || bounds.height <= 0) {
          return null
        }
        return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 }
      }, worktreeId),
    rendererActionTimeoutMs
  )
  if (!rect) {
    throw new Error(`Could not find rendered worktree card for ${worktreeId}`)
  }
  await runWithTimeout(
    `click worktree card ${worktreeId}`,
    () => page.mouse.click(rect.x, rect.y),
    rendererActionTimeoutMs
  )
}

async function activateWorktreeTerminal(page, worktreeId) {
  await clickWorktreeCard(page, worktreeId)
  await pollUntil(
    `active worktree ${worktreeId}`,
    () =>
      page.evaluate((id) => {
        const state = window.__store?.getState?.()
        return state?.activeWorktreeId === id && state.activeTabType === 'terminal'
      }, worktreeId),
    Boolean,
    30_000
  )
}

// Require a bound active PTY before hiding so the starting terminal is warm.
async function waitForBoundTerminal(page, worktreeId) {
  return await pollUntil(
    `pty bound ${worktreeId}`,
    () =>
      page.evaluate((id) => {
        const state = window.__store?.getState?.()
        const tabId =
          state?.activeWorktreeId === id && state.activeTabType === 'terminal'
            ? state.activeTabId
            : (state?.activeTabIdByWorktree?.[id] ?? null)
        const manager = tabId ? window.__paneManagers?.get(tabId) : null
        const pane = manager?.getActivePane?.() ?? manager?.getPanes?.()?.[0] ?? null
        return pane?.container?.dataset?.ptyId ?? null
      }, worktreeId),
    Boolean,
    30_000,
    10
  )
}

// Fill ~lineCount rows and wait for buffer growth so cold replay measures busy-TUI-sized snapshots; return observed serialized length.
async function primeScrollback(page, worktreeId, lineCount) {
  const ptyId = await page.evaluate((id) => {
    const state = window.__store?.getState?.()
    const tabId =
      state?.activeWorktreeId === id && state.activeTabType === 'terminal'
        ? state.activeTabId
        : (state?.activeTabIdByWorktree?.[id] ?? null)
    const manager = tabId ? window.__paneManagers?.get(tabId) : null
    const pane = manager?.getActivePane?.() ?? manager?.getPanes?.()?.[0] ?? null
    return pane?.container?.dataset?.ptyId ?? null
  }, worktreeId)
  if (!ptyId) {
    throw new Error(`No pty to prime for ${worktreeId}`)
  }
  // A single command that emits many numbered 80-col lines. seq is POSIX-ish;
  // fall back handled by awk for portability.
  const cmd = `awk 'BEGIN{for(i=0;i<${lineCount};i++)printf "%04d %s\\n", i, "cold-park-scrollback-priming-line-padding-to-eighty-cols-000000"}'\n`
  await page.evaluate(({ id, c }) => window.api.pty.write(id, c), { id: ptyId, c: cmd })
  return await pollUntil(
    `scrollback primed ${worktreeId}`,
    () =>
      page.evaluate((id) => {
        const state = window.__store?.getState?.()
        const tabId =
          state?.activeWorktreeId === id && state.activeTabType === 'terminal'
            ? state.activeTabId
            : (state?.activeTabIdByWorktree?.[id] ?? null)
        const manager = tabId ? window.__paneManagers?.get(tabId) : null
        const pane = manager?.getActivePane?.() ?? manager?.getPanes?.()?.[0] ?? null
        const content = pane?.serializeAddon?.serialize?.() ?? ''
        return content.length
      }, worktreeId),
    (len) => Number.isFinite(len) && len > lineCount * 40,
    20_000,
    100
  ).catch(() => 0)
}

function activeTabIdFor(page, worktreeId) {
  return page.evaluate((id) => {
    const state = window.__store?.getState?.()
    return (
      (state?.activeWorktreeId === id && state.activeTabType === 'terminal'
        ? state.activeTabId
        : (state?.activeTabIdByWorktree?.[id] ?? null)) ?? null
    )
  }, worktreeId)
}

/** Times a reveal of `targetId` (must currently be hidden). Returns the three
 *  phase timings measured from the switch-back click. */
async function timeReveal(page, targetId) {
  const t0 = Date.now()
  await clickWorktreeCard(page, targetId)
  await pollUntil(
    `reveal activation ${targetId}`,
    () =>
      page.evaluate((id) => {
        const state = window.__store?.getState?.()
        return state?.activeWorktreeId === id && state.activeTabType === 'terminal'
      }, targetId),
    Boolean,
    30_000,
    5
  )
  const activationMs = Date.now() - t0
  await pollUntil(
    `reveal pty ${targetId}`,
    () =>
      page.evaluate((id) => {
        const state = window.__store?.getState?.()
        const tabId =
          state?.activeWorktreeId === id && state.activeTabType === 'terminal'
            ? state.activeTabId
            : (state?.activeTabIdByWorktree?.[id] ?? null)
        const manager = tabId ? window.__paneManagers?.get(tabId) : null
        const pane = manager?.getActivePane?.() ?? manager?.getPanes?.()?.[0] ?? null
        return pane?.container?.isConnected ? (pane?.container?.dataset?.ptyId ?? null) : null
      }, targetId),
    Boolean,
    30_000,
    5
  )
  const ptyBindMs = Date.now() - t0
  await runWithTimeout(
    'reveal paint settle',
    () =>
      page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      ),
    rendererActionTimeoutMs
  )
  const paintSettleMs = Date.now() - t0
  return { activationMs, ptyBindMs, paintSettleMs }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Prefer parkedTabIds; without debug wiring require both manager and tab DOM absence after TerminalPane unmount.
function isTabParked(page, tabId) {
  return page.evaluate((id) => {
    const handleIds = window.__terminalParkingDebug?.parkedTabIds?.()
    if (Array.isArray(handleIds)) {
      return { source: 'handle', parked: handleIds.includes(id) }
    }
    // Fallback (no debug handle): a parked tab's manager leaves __paneManagers.
    const managerGone = !(window.__paneManagers && window.__paneManagers.has(id))
    return { source: 'manager', parked: managerGone }
  }, tabId)
}

async function debugSnapshot(page, tabId, worktreeId) {
  return page.evaluate(
    ({ id, wtId }) => {
      const state = window.__store?.getState?.()
      const tabsByWorktree = state?.tabsByWorktree ?? {}
      const tab = Object.values(tabsByWorktree)
        .flat()
        .find((t) => t?.id === id)
      const wtTabs = tabsByWorktree[wtId] ?? []
      return {
        handlePresent: typeof window.__terminalParkingDebug?.parkedTabIds === 'function',
        parkDelayMs: window.__terminalParkingDebug?.parkDelayMs ?? null,
        parkedHandleIds: window.__terminalParkingDebug?.parkedTabIds?.() ?? null,
        worktreeVerdicts: window.__terminalParkingDebug?.worktreeVerdicts?.() ?? null,
        managerPresent: Boolean(window.__paneManagers?.has(id)),
        managerKeys: window.__paneManagers ? Array.from(window.__paneManagers.keys()) : null,
        ptyId: tab?.ptyId ?? null,
        worktreeTabCount: wtTabs.length,
        worktreeTabPtyIds: wtTabs.map((t) => t?.ptyId ?? null),
        activeTabIdByWorktree: state?.activeTabIdByWorktree?.[wtId] ?? null,
        parkingEnabled: state?.settings?.terminalHiddenViewParking !== false
      }
    },
    { id: tabId, wtId: worktreeId }
  )
}

// The sidebar order wraps, so the primary's neighbors are the rows just before and after it.
async function pickColdTarget(page, worktrees, primaryId) {
  await sleep(NEIGHBOR_PREWARM_SETTLE_MS)
  const order = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll('[data-worktree-id]')].map((row) => row.dataset.worktreeId)
    )
  ])
  const index = order.indexOf(primaryId)
  const neighbors =
    index === -1
      ? new Set()
      : new Set([
          order[(index - 1 + order.length) % order.length],
          order[(index + 1) % order.length]
        ])
  const others = worktrees.filter((w) => w.id !== primaryId)
  const far = others.find((w) => !neighbors.has(w.id))
  const target = far ?? others[0]
  if (!far) {
    console.warn(
      '[cold-park] every worktree is a sidebar neighbor of the primary; cold cycles may not park'
    )
  }
  const spacer = others.find((w) => w.id !== target.id)
  return { target: { ...target, isNeighbor: !far }, spacer }
}

// Confirm parking before timing the cold reveal.
async function runColdCycle(page, primaryId, targetId, spacerId, wantDebug, scrollbackLines) {
  await activateWorktreeTerminal(page, targetId)
  await waitForBoundTerminal(page, targetId)
  if (scrollbackLines > 0) {
    await primeScrollback(page, targetId, scrollbackLines)
  }
  const targetTabId = await activeTabIdFor(page, targetId)
  // Why: parking never takes the last-hidden worktree, so pass through a spacer before going back.
  await activateWorktreeTerminal(page, spacerId)
  await waitForBoundTerminal(page, spacerId)
  await activateWorktreeTerminal(page, primaryId)
  const parked = await pollUntil(
    `cold-park ${targetTabId}`,
    () => isTabParked(page, targetTabId),
    (result) => result?.parked === true,
    COLD_PARK_CONFIRM_TIMEOUT_MS,
    50
  ).then(
    () => true,
    () => false
  )
  // An unparked sample records why, so a regression in parking explains itself in the report.
  const diag = wantDebug || !parked ? await debugSnapshot(page, targetTabId, targetId) : null
  const timings = await timeReveal(page, targetId)
  return { ...timings, parkedConfirmed: parked, diag }
}

// Reveal before the delay and require no parking for the warm arm.
async function runWarmCycle(page, primaryId, targetId, scrollbackLines) {
  await activateWorktreeTerminal(page, targetId)
  await waitForBoundTerminal(page, targetId)
  if (scrollbackLines > 0) {
    await primeScrollback(page, targetId, scrollbackLines)
  }
  const targetTabId = await activeTabIdFor(page, targetId)
  await activateWorktreeTerminal(page, primaryId)
  await sleep(WARM_REVEAL_AFTER_MS)
  const parked = await isTabParked(page, targetTabId)
  const timings = await timeReveal(page, targetId)
  return { ...timings, parkedConfirmed: parked?.parked === true }
}

function summarize(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  if (!sorted.length) {
    return null
  }
  const at = (f) => sorted[Math.min(sorted.length - 1, Math.round(f * (sorted.length - 1)))]
  return {
    count: sorted.length,
    median: Math.round(at(0.5)),
    p95: Math.round(at(0.95)),
    max: sorted.at(-1)
  }
}

// An unparked cold sample was a warm reveal, so `onlyParked` keeps it out of the timings.
function summarizeArm(name, samples, { onlyParked = false } = {}) {
  const timed = onlyParked ? samples.filter((s) => s.parkedConfirmed) : samples
  const fields = {}
  for (const key of ['activationMs', 'ptyBindMs', 'paintSettleMs']) {
    fields[key] = summarize(timed.map((s) => s[key]))
  }
  return {
    name,
    samples: samples.length,
    timedSamples: timed.length,
    parkedConfirmed: samples.filter((s) => s.parkedConfirmed).length,
    fields
  }
}

async function main() {
  const args = parseArgs()
  const startedAt = Date.now()
  const report = {
    label: args.label,
    startedAt: new Date(startedAt).toISOString(),
    platform: `${process.platform} ${os.release()}`,
    parkDelayMs: PARK_DELAY_MS,
    args: { cycles: args.cycles, scrollbackLines: args.scrollbackLines },
    arms: {},
    summaries: [],
    cleanupErrors: []
  }
  let fixture = null
  let userDataDir = null
  let launched = null
  let browser = null
  let page = null
  try {
    fixture = createLocalRepoFixture()
    const cdpPort = await pickFreePort()
    userDataDir = createShortUserDataDirectory()
    // Pass shortened cold/hot retention through launchDevApp so parking is observable.
    process.env.ORCA_E2E_TERMINAL_PARKING_DELAY_MS = String(PARK_DELAY_MS)
    console.log(
      `[cold-park] fixture=${fixture.baseDir} userData=${userDataDir} cdp=${cdpPort} parkDelay=${PARK_DELAY_MS}ms`
    )
    launched = launchDevApp({ cdpPort, userDataDir })
    const connected = await connectToApp(cdpPort)
    browser = connected.browser
    page = connected.page
    await waitForStoreReady(page)
    await installRendererProbe(page)
    const setup = await setupWorkspaces(page, fixture)
    let worktrees = setup.worktrees
    // Poll registration because external-worktree discovery may lag setup evaluate.
    if (worktrees.length < 5) {
      // Refetch each poll so a missed initial scan can discover imported paths.
      worktrees = await pollUntil(
        'worktrees registered',
        () =>
          page.evaluate(async (repoId) => {
            await window.__store
              ?.getState?.()
              ?.fetchWorktrees?.(repoId, { requireAuthoritative: true })
              .catch(() => undefined)
            const state = window.__store?.getState?.()
            const list = state?.worktreesByRepo?.[repoId] ?? []
            return list.map((w) => ({
              id: w.id,
              path: w.path,
              displayName: w.displayName,
              isMainWorktree: w.isMainWorktree
            }))
          }, setup.repoId),
        (list) => Array.isArray(list) && list.length >= 5,
        30_000,
        500
      )
    }
    if (worktrees.length < 5) {
      throw new Error(`Expected >=5 worktrees, got ${worktrees.length}`)
    }
    const primary = worktrees.find((w) => w.isMainWorktree) ?? worktrees[0]
    await activateWorktreeTerminal(page, primary.id)
    await waitForBoundTerminal(page, primary.id)
    // Why: the sidebar keeps the active workspace's keyboard neighbors warm, and a warm worktree never
    // parks, so the cold target must not be one step up or down from the primary.
    const { target } = await pickColdTarget(page, worktrees, primary.id)
    report.coldTargetIsNeighbor = target.isNeighbor

    // Poll debug registration through first pane mount rather than read once.
    const debugReady = await pollUntil(
      'parking debug handle',
      () => page.evaluate(() => typeof window.__terminalParkingDebug?.parkedTabIds === 'function'),
      Boolean,
      10_000,
      100
    ).then(
      () => true,
      () => false
    )
    report.parkingDebugHandlePresent = debugReady

    const cold = []
    const warm = []
    console.log(`[cold-park] running ${args.cycles} cold + ${args.cycles} warm cycles`)
    for (let i = 0; i < args.cycles; i++) {
      warm.push(
        await runWithTimeout(
          `warm cycle ${i}`,
          () => runWarmCycle(page, primary.id, target.id, args.scrollbackLines),
          scenarioTimeoutMs
        )
      )
      // A recency-sorted sidebar reorders as cycles run, so re-pick a non-neighbor target each time.
      await activateWorktreeTerminal(page, primary.id)
      const pick = await pickColdTarget(page, worktrees, primary.id)
      report.coldTargetIsNeighbor ||= pick.target.isNeighbor
      const coldResult = await runWithTimeout(
        `cold cycle ${i}`,
        () =>
          runColdCycle(
            page,
            primary.id,
            pick.target.id,
            pick.spacer.id,
            i === 0,
            args.scrollbackLines
          ),
        scenarioTimeoutMs
      )
      if (i === 0 && coldResult.diag) {
        report.firstColdDiag = coldResult.diag
        console.log(`[cold-park] first-cold diag: ${JSON.stringify(coldResult.diag)}`)
      }
      if (!coldResult.parkedConfirmed && coldResult.diag) {
        report.unparkedColdDiags = [
          ...(report.unparkedColdDiags ?? []),
          { cycle: i, ...coldResult.diag }
        ]
      }
      cold.push(coldResult)
    }
    report.arms.cold = cold
    report.arms.warm = warm
    report.summaries.push(summarizeArm('cold', cold, { onlyParked: true }))
    report.summaries.push(summarizeArm('warm', warm))
    report.finalDiagnostics = await collectRendererDiagnostics(page)
  } finally {
    report.elapsedMs = Date.now() - startedAt
    if (browser) {
      await browser.close().catch(() => undefined)
    }
    if (launched) {
      try {
        await stopDevApp(launched.child)
      } catch (error) {
        report.cleanupErrors.push(error instanceof Error ? error.message : String(error))
      }
      report.appLogsTail = launched.logs.slice(-60)
    }
    // The terminal daemon runs detached in its own process group, so stopping the app never reaches it.
    const stop =
      userDataDir && process.platform !== 'win32' ? await stopCopyDaemonsConfirmed(userDataDir) : {}
    if (stop.error) {
      report.cleanupErrors.push(`kept ${userDataDir} (daemon cleanup unconfirmed): ${stop.error}`)
    }
    if (!args.keep) {
      if (fixture) {
        safeRemoveLocalDirectory(fixture.baseDir, report.cleanupErrors)
      }
      if (userDataDir && !stop.error) {
        safeRemoveLocalDirectory(userDataDir, report.cleanupErrors)
      }
    }
    const stamp = new Date(startedAt).toISOString().replace(/[:.]/g, '-')
    const reportPath = path.resolve(
      args.reportPath ??
        path.join(
          rootDir,
          'tests',
          'tools',
          'benchmarks',
          'results',
          `cold-park-${args.label}-${stamp}.json`
        )
    )
    mkdirSync(path.dirname(reportPath), { recursive: true })
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`)
    console.log(`[cold-park] report=${reportPath}`)
    const coldArm = report.summaries.find((s) => s.name === 'cold')
    if (coldArm && coldArm.parkedConfirmed < coldArm.samples) {
      console.log(
        `[cold-park] WARNING: only ${coldArm.parkedConfirmed}/${coldArm.samples} cold reveals were confirmed parked — only those are in the cold timings`
      )
    }
    for (const summary of report.summaries) {
      console.log(
        `[cold-park] ${summary.name}: samples=${summary.samples} parkedConfirmed=${summary.parkedConfirmed}/${summary.samples} timed=${summary.timedSamples}`
      )
      for (const [field, stats] of Object.entries(summary.fields)) {
        if (stats) {
          console.log(
            `[cold-park]   ${field}: median=${stats.median}ms p95=${stats.p95}ms max=${stats.max}ms`
          )
        }
      }
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error))
  process.exit(1)
})
