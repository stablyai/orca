#!/usr/bin/env node
// Off-main step 0 rig: one hidden copy per run, measured windows (idle, storms, stall, browser, restore burst), raw files per window.
// Usage: node tests/tools/offmain-load-rig/run-offmain-load-rig.mjs --profile small|p300|p1900 --round <n> [--work-root <dir>]
//        [--window-s 60] [--idle-s 300] [--only <window,...>]
// Prereq: an e2e-mode build in out/ (see README.md). Results: <work-root>/runs/<run>/ and <work-root>/results.ndjson.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { continueAfterRestart } from '../../../config/scripts/performance/fleet-gate/fleet-gate-launch-burst.mjs'
import { copyProfile } from '../../../config/scripts/performance/fleet-gate/fleet-gate-copies.mjs'
import {
  buildSyntheticFleetSeed,
  readFleetCensus,
  SEED_SHAPE
} from '../../../config/scripts/performance/fleet-gate/fleet-gate-synthetic-seed.mjs'
import {
  activateRigApp,
  appendPidLog,
  launchRigApp,
  mainThreadPriority,
  repoRoot
} from './rig-app.mjs'
import { newWindowsSince, onScreenWindows, suspiciousWindows } from './rig-onscreen-windows.mjs'
import { parseMainThread, sampleMainThread } from './rig-native-sample.mjs'
import { diffTree, mainThreadCpuMs, sampleTree, windowThreadId } from './rig-process-sampling.mjs'
import {
  findActivePty,
  openBrowserBeside,
  pointChatsAtStub,
  setupFocusedCat,
  startChatStorms,
  startTerminalStorms,
  typeIntoFocused,
  timeTerminalCreates,
  writeChatStub
} from './rig-workloads.mjs'

const PROFILES = {
  small: { worktrees: 60, folders: 0, chats: 0, terminals: 0 },
  p300: { worktrees: 280, folders: 20, chats: 280, terminals: 30 },
  p1900: SEED_SHAPE
}
// 25 storms at 24 KB/s is the plan's 0.6 MB/s.
const STORM_BYTES_PER_TERMINAL = 24_000
const BROWSER_URL = 'https://en.wikipedia.org/wiki/Terminal_emulator'
const FRONTMOST = process.env.ORCA_OFFMAIN_RIG_FRONTMOST === '1'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function parseArgs() {
  const args = {
    profile: 'small',
    round: 0,
    workRoot: path.join(os.homedir(), 'orca-lanes', 'offmain-step0-rig'),
    windowS: 60,
    idleS: 300,
    only: null
  }
  const argv = process.argv.slice(2)
  for (let i = 0; i < argv.length; i += 1) {
    const next = () => argv[++i]
    switch (argv[i]) {
      case '--profile':
        args.profile = next()
        break
      case '--round':
        args.round = Number(next())
        break
      case '--work-root':
        args.workRoot = next()
        break
      case '--window-s':
        args.windowS = Number(next())
        break
      case '--idle-s':
        args.idleS = Number(next())
        break
      case '--only':
        args.only = next().split(',')
        break
      default:
        throw new Error(`unknown argument ${argv[i]}`)
    }
  }
  if (!PROFILES[args.profile]) {
    throw new Error(`unknown profile ${args.profile}`)
  }
  return args
}

const rotate = (list, by) => list.map((_, i) => list[(i + by) % list.length])

async function ensureSeed(args, pidLog) {
  const seedDir = path.join(args.workRoot, 'seeds', args.profile)
  const receiptPath = path.join(seedDir, '.fleet-seed.json')
  if (fs.existsSync(receiptPath)) {
    return seedDir
  }
  console.log(`[rig] seeding ${args.profile}`)
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim()
  await buildSyntheticFleetSeed({
    seedDir,
    workDir: path.join(args.workRoot, 'seed-work', args.profile),
    // Every linked worktree of a corpus is a workspace, so each size gets its own corpus.
    corpusDir: `${process.env.ORCA_OFFMAIN_RIG_CORPUS ?? path.join(os.homedir(), '.cache', 'orca-fleet-gate', 'corpus')}${
      PROFILES[args.profile].worktrees === SEED_SHAPE.worktrees
        ? ''
        : `-${PROFILES[args.profile].worktrees}`
    }`,
    builtBy: sha,
    shape: PROFILES[args.profile],
    // The gate's corpus lock reads ps; on Windows the rig's corpus sits in its own scratch folder.
    ...(process.platform === 'win32' ? { corpusLock: () => () => {} } : {}),
    launch: async (userDataDir) => {
      const rig = await launchRigApp({
        userDataDir,
        outDir: path.join(args.workRoot, 'seed-out', args.profile),
        label: `seed-${args.profile}`,
        spans: false,
        pidLog
      })
      return { page: rig.page, close: () => rig.close() }
    }
  })
  return seedDir
}

function summarize(values) {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b)
  if (sorted.length === 0) {
    return null
  }
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
  const round = (value) => Math.round(value * 10) / 10
  return {
    n: sorted.length,
    p50: round(at(0.5)),
    p90: round(at(0.9)),
    p99: round(at(0.99)),
    max: round(sorted.at(-1))
  }
}

class RigRun {
  constructor(args) {
    this.args = args
    this.runId = `${args.profile}-r${args.round}-${new Date().toISOString().replace(/[:.]/g, '-')}`
    this.runDir = path.join(args.workRoot, 'runs', this.runId)
    this.userDataDir = path.join(this.runDir, 'user-data')
    this.outDir = path.join(this.runDir, 'out')
    this.pidLog = path.join(args.workRoot, 'pids.ndjson')
    this.resultsPath = path.join(args.workRoot, 'results.ndjson')
    this.baselineWindows = onScreenWindows()
    this.stormOffset = 0
    this.rig = null
  }

  record(line) {
    const entry = {
      run: this.runId,
      profile: this.args.profile,
      round: this.args.round,
      platform: `${process.platform}-${os.arch()}`,
      ...line
    }
    fs.appendFileSync(this.resultsPath, `${JSON.stringify(entry)}\n`)
    console.log(`[rig] ${line.window ?? line.kind}: ${JSON.stringify(entry).slice(0, 400)}`)
  }

  checkScreen(stage) {
    const fresh = newWindowsSince(this.baselineWindows)
    const rigPids = this.rig
      ? [
          this.rig.child.pid,
          this.rig.mainPid,
          ...sampleTree(this.rig.mainPid, []).processes.map((row) => row.pid)
        ]
      : []
    // Frontmost A/B: the copy's own window is meant to be on screen; dialogs still stop the run.
    const bad = suspiciousWindows(fresh, FRONTMOST ? [] : rigPids)
    if (bad.length > 0) {
      throw new Error(
        `stopping: a dialog or rig window appeared on screen at ${stage}: ${JSON.stringify(bad)}`
      )
    }
  }

  async launch(label, extraEnv = {}) {
    this.rig = await launchRigApp({
      extraEnv,
      userDataDir: this.userDataDir,
      outDir: this.outDir,
      label: `${this.runId}-${label}`,
      spans: true,
      pidLog: this.pidLog
    })
    this.checkScreen(`launch ${label}`)
    this.mainThreadId = null
    this.mainThreadPriority =
      process.platform === 'darwin' ? mainThreadPriority(this.rig.mainPid) : null
    if (process.platform === 'win32') {
      const hwnd = await this.rig.app.evaluate(({ BrowserWindow }) => {
        const handle = BrowserWindow.getAllWindows()[0]?.getNativeWindowHandle()
        return handle ? handle.readBigUInt64LE(0).toString() : null
      })
      this.mainThreadId = hwnd ? windowThreadId(hwnd) : null
    }
    return this.rig
  }

  async setFocus(ptyId) {
    await this.rig.app.evaluate(
      (_electron, id) => globalThis.__offmainRig.setFocus(id, [id]),
      ptyId
    )
  }

  async measure(
    window,
    {
      durationMs,
      type = true,
      profile = true,
      spans = true,
      stallMs = 0,
      nativeSample = false,
      loopResolutionMs = 1,
      during = null,
      trace = false,
      extra = {}
    }
  ) {
    const { app, mainPid } = this.rig
    if (FRONTMOST) {
      await activateRigApp(app)
      await sleep(1_000)
    }
    const priorityAtStart = process.platform === 'darwin' ? mainThreadPriority(mainPid) : null
    const daemons = this.rig.daemonPids()
    const treeBefore = sampleTree(mainPid, daemons)
    const threadBefore = mainThreadCpuMs(mainPid, this.mainThreadId)
    await app.evaluate(
      (_electron, options) => globalThis.__offmainRig.startWindow(options.window, options),
      { window, profile, spans, stallMs, loopResolutionMs }
    )
    const rssPeaks = {}
    let sampling = true
    const sampler = (async () => {
      while (sampling) {
        await sleep(10_000)
        for (const row of sampleTree(mainPid, daemons).processes) {
          rssPeaks[row.role] = Math.max(rssPeaks[row.role] ?? 0, row.rssKb / 1024)
        }
      }
    })()
    const native = nativeSample
      ? sleep(3_000).then(() =>
          sampleMainThread(
            mainPid,
            Math.max(5, Math.floor(durationMs / 1000) - 6),
            path.join(this.outDir, `${window}.sample.txt`),
            this.pidLog
          )
        )
      : Promise.resolve(null)
    if (trace) {
      // Chromium's own trace of the browser main thread: names the native tasks V8's profiler sees as idle.
      await app.evaluate(({ contentTracing }) =>
        contentTracing.startRecording({
          included_categories: [
            'toplevel',
            'toplevel.flow',
            'ipc',
            'mojom',
            'electron',
            'node',
            'v8',
            'disabled-by-default-devtools.timeline'
          ]
        })
      )
    }
    const duringResult = during ? await during() : null
    const keys = type
      ? await typeIntoFocused(this.rig.page, { ptyId: this.focusPtyId, durationMs })
      : (await sleep(durationMs), [])
    sampling = false
    const tracePath = trace
      ? await app.evaluate(
          ({ contentTracing }, file) => contentTracing.stopRecording(file),
          path.join(this.outDir, `${window}.trace.json`)
        )
      : null
    const main = await app.evaluate(() => globalThis.__offmainRig.stopWindow())
    await sampler
    const nativeFile = await native
    const threadAfter = mainThreadCpuMs(mainPid, this.mainThreadId)
    const tree = diffTree(treeBefore, sampleTree(mainPid, daemons))
    fs.writeFileSync(path.join(main.dir, 'keys.json'), JSON.stringify(keys))
    const echo = summarize(keys.map((key) => key.ms))
    this.record({
      kind: 'window',
      window,
      dir: main.dir,
      durationMs,
      probes: { profile, spans, stallMs, nativeSample },
      nativeMainThread: nativeFile ? parseMainThread(nativeFile) : null,
      echo,
      echoTimeouts: keys.filter((key) => key.ms === null).length,
      mainLoop: main.loop,
      gaps: main.gaps,
      focusLog: main.focusLog,
      frontmost: FRONTMOST,
      mainThreadPriorityAtStart: priorityAtStart,
      mainThreadPriorityAtEnd: process.platform === 'darwin' ? mainThreadPriority(mainPid) : null,
      mainThreadPriority: this.mainThreadPriority,
      tiersRaised: process.env.ORCA_OFFMAIN_RIG_TIERS === '0',
      mainThreadCpuPct:
        threadBefore !== null && threadAfter !== null
          ? Math.round(((threadAfter - threadBefore) / main.wallMs) * 1000) / 10
          : null,
      mainProcessCpuPct: Math.round((main.cpuMs / main.wallMs) * 1000) / 10,
      roles: tree.roles,
      rssPeakMb: Object.fromEntries(
        Object.entries(rssPeaks).map(([role, mb]) => [role, Math.round(mb)])
      ),
      counts: {
        spans: main.spans,
        inputs: main.inputs,
        echoes: main.echoes,
        daemonWrites: main.daemonWrites,
        gc: main.gc
      },
      ...(duringResult ? { during: duringResult } : {}),
      ...(tracePath ? { tracePath } : {}),
      ...extra
    })
    this.checkScreen(window)
  }

  /** First workspace for the next load; wraps so a small profile reuses workspaces (the focused one, index 0, never). */
  nextOffset(count) {
    const span = PROFILES[this.args.profile].worktrees - 1 - count
    const offset = 1 + (this.stormOffset % Math.max(1, span))
    this.stormOffset += count
    return offset
  }

  async storms(terminals, chats, seconds) {
    const offset = this.nextOffset(terminals + chats)
    const [term, chat] = await Promise.all([
      startTerminalStorms(this.rig.page, {
        count: terminals,
        offset,
        bytesPerSecond: STORM_BYTES_PER_TERMINAL,
        seconds
      }),
      chats > 0
        ? startChatStorms(this.rig.page, { count: chats, offset: offset + terminals, seconds })
        : { sessionIds: [], refused: [] }
    ])
    return {
      terminals: term,
      chats: {
        started: chat.sessionIds.length,
        refused: chat.refused.length,
        sessionIds: chat.sessionIds
      }
    }
  }

  async stormWindow(
    window,
    {
      terminals,
      chats,
      stallMs = 0,
      browser = false,
      probes = true,
      nativeSample = false,
      trace = false
    }
  ) {
    const durationMs = this.args.windowS * 1000
    const started = await this.storms(terminals, chats, this.args.windowS + 25)
    let browserTab = null
    if (browser) {
      browserTab = await openBrowserBeside(this.rig.page, {
        worktreeId: this.focusWorktreeId,
        url: BROWSER_URL
      })
    }
    await sleep(12_000)
    const contents = await this.rig.app.evaluate(({ webContents }) =>
      webContents.getAllWebContents().map((item) => item.getURL().slice(0, 80))
    )
    await this.measure(window, {
      durationMs,
      profile: probes,
      spans: probes,
      stallMs,
      nativeSample,
      trace,
      extra: {
        load: {
          terminals: started.terminals.ok,
          chats: started.chats.started,
          chatRefusals: started.chats.refused,
          browser: Boolean(browserTab?.tabId),
          webContents: contents
        }
      }
    })
    if (browserTab?.tabId) {
      await this.rig.page.evaluate(
        (id) => window.__store.getState().closeBrowserTab(id),
        browserTab.tabId
      )
    }
    // Storms end on their own; wait so the next window starts quiet.
    await sleep(15_000)
  }

  async restartBurst() {
    const started = await this.storms(25, 25, 900)
    await sleep(15_000)
    await this.rig.close({ keepDaemon: true })
    const restartAt = Date.now()
    await this.launch('restore')
    const readyMs = Date.now() - restartAt
    const ptyId = await findActivePty(this.rig.page)
    this.focusPtyId = ptyId
    await this.setFocus(ptyId)
    const continued = continueAfterRestart(this.rig.page, started.chats.sessionIds).catch(
      (error) => ({ error: String(error) })
    )
    await this.measure('restore-burst', {
      durationMs: 45_000,
      extra: { readyMs, startup: this.rig.startup, restoredPty: Boolean(ptyId) }
    })
    this.record({
      kind: 'restore-continuation',
      window: 'restore-burst',
      continued: await continued
    })
  }

  async run() {
    const args = this.args
    fs.mkdirSync(this.runDir, { recursive: true })
    const seedDir = await ensureSeed(args, this.pidLog)
    copyProfile(seedDir, this.userDataDir)
    const coldAt = Date.now()
    await this.launch('cold', { ORCA_OFFMAIN_RIG_STARTUP_PROFILE: '1' })
    const startupWindow = await this.rig.app.evaluate(() => globalThis.__offmainRig.stopWindow())
    this.record({
      kind: 'window',
      window: 'startup',
      dir: startupWindow.dir,
      durationMs: startupWindow.wallMs,
      probes: { profile: true, spans: true, stallMs: 0, nativeSample: false },
      mainLoop: startupWindow.loop
    })
    this.record({
      kind: 'startup',
      window: 'cold-start',
      readyMs: Date.now() - coldAt,
      startup: this.rig.startup,
      census: await readFleetCensus(this.rig.page).catch(() => null)
    })
    try {
      await pointChatsAtStub(this.rig.page, writeChatStub(path.join(this.runDir, 'stub')))
      const focus = await setupFocusedCat(this.rig.page)
      this.focusPtyId = focus.ptyId
      this.focusWorktreeId = focus.worktreeId
      await this.setFocus(focus.ptyId)
      await sleep(20_000)
      const want = (name) => !args.only || args.only.includes(name)
      if (want('idle')) {
        // Probe-free: the profiler and spans would be most of an idle main's CPU.
        await this.measure('idle', {
          durationMs: args.idleS * 1000,
          type: false,
          profile: false,
          spans: false,
          loopResolutionMs: 20
        })
      }
      if (want('idle-profiled')) {
        await this.measure('idle-profiled', { durationMs: 60_000, type: false })
      }
      if (want('idle-native')) {
        await this.measure('idle-native', {
          durationMs: 30_000,
          type: false,
          profile: false,
          spans: false,
          nativeSample: true
        })
      }
      const plan =
        args.profile === 'small'
          ? rotate(
              [
                ['s10x5', { terminals: 10, chats: 5 }],
                ['s10x5-noprobe', { terminals: 10, chats: 5, probes: false }],
                ['s10x5-stall200', { terminals: 10, chats: 5, stallMs: 200 }],
                ['s10x5-browser', { terminals: 10, chats: 5, browser: true }],
                ['s10x5-native', { terminals: 10, chats: 5, probes: false, nativeSample: true }],
                ['s10x5-trace', { terminals: 10, chats: 5, probes: false, trace: true }],
                ['s25x25', { terminals: 25, chats: 25 }]
              ],
              args.round
            )
          : rotate(
              [
                ['s10x5', { terminals: 10, chats: 5 }],
                ['s10x5-browser', { terminals: 10, chats: 5, browser: true }],
                [
                  's10x5-browser-native',
                  { terminals: 10, chats: 5, browser: true, probes: false, nativeSample: true }
                ]
              ],
              args.round
            )
      for (const [name, options] of plan) {
        if (want(name)) {
          await this.stormWindow(name, options)
        }
      }
      if (args.profile === 'small' && want('terminal-create')) {
        const offset = this.nextOffset(10)
        await this.measure('terminal-create', {
          durationMs: 2_000,
          type: false,
          during: () => timeTerminalCreates(this.rig.page, { count: 10, offset })
        })
      }
      if (args.profile === 'small' && want('restore-burst')) {
        await this.restartBurst()
      }
    } finally {
      await this.rig.close()
      appendPidLog(this.pidLog, { label: this.runId, kind: 'run-closed' })
    }
  }
}

const args = parseArgs()
const run = new RigRun(args)
// A stopped rig must still close its copy and daemons.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    console.error(`[rig] ${signal}: closing the copy`)
    Promise.resolve(run.rig?.close())
      .catch(() => {})
      .finally(() => process.exit(130))
  })
}
try {
  await run.run()
  console.log(`[rig] done ${run.runDir}`)
} catch (error) {
  console.error(`[rig] failed: ${error?.stack ?? error}`)
  process.exitCode = 1
}
