// Launches one hidden rig copy of the built app (out/) on its own user-data dir with the real HOME, and stops only its own PIDs.
import { _electron as electron } from '@stablyai/playwright-test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { waitForAppWindow } from '../../../config/scripts/performance/fleet-gate/fleet-gate-app-ready.mjs'
import {
  readDaemonPids as readUnixDaemonPids,
  stopCopyDaemons
} from '../../../config/scripts/performance/fleet-gate/fleet-gate-copies.mjs'
import { readWindowsDaemonPids, stopWindowsDaemons } from './rig-process-table.mjs'

// The gate's daemon helpers read ps, which Windows lacks.
const readDaemonPids = (userDataDir) =>
  process.platform === 'win32'
    ? readWindowsDaemonPids(userDataDir)
    : readUnixDaemonPids(userDataDir)
const stopDaemons = async (userDataDir) =>
  process.platform === 'win32' ? stopWindowsDaemons(userDataDir) : stopCopyDaemons(userDataDir)

const rigDir = import.meta.dirname
export const repoRoot = path.resolve(rigDir, '..', '..', '..')
const preload = path.join(rigDir, 'rig-main-preload.cjs')

/** The launching Orca's own values must not reach the copy, or it would attach to that Orca. */
function rigEnv({ userDataDir, outDir, spans, extraEnv }) {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !key.startsWith('ORCA_') &&
        !['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR'].includes(key)
    )
  )
  return {
    ...inherited,
    NODE_ENV: 'development',
    ...(process.env.ORCA_OFFMAIN_RIG_ALLOW_APP_NAP === '1'
      ? { ORCA_OFFMAIN_RIG_ALLOW_APP_NAP: '1' }
      : {}),
    // Owner-approved frontmost A/B only: a visible, focused copy.
    ...(process.env.ORCA_OFFMAIN_RIG_FRONTMOST === '1' ? {} : { ORCA_BACKGROUND_LAUNCH: '1' }),
    ORCA_DEV_USER_DATA_PATH: userDataDir,
    ORCA_DAEMON_MAX_HOST_TERMINALS: '2048',
    ORCA_STARTUP_DIAGNOSTICS: '1',
    ORCA_OFFMAIN_RIG_OUT: outDir,
    ORCA_OFFMAIN_RIG_SPANS: spans ? '1' : '0',
    ...extraEnv
  }
}

export function appendPidLog(pidLog, entry) {
  fs.mkdirSync(path.dirname(pidLog), { recursive: true })
  fs.appendFileSync(pidLog, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`)
}

/** Launches hidden; close() quits gracefully, then kills only the recorded app PID and its verified daemons. */
export async function launchRigApp({ userDataDir, outDir, label, spans, pidLog, extraEnv = {} }) {
  const executablePath = createRequire(path.join(repoRoot, 'package.json'))('electron')
  fs.mkdirSync(outDir, { recursive: true })
  const launchedAt = Date.now()
  const app = await electron.launch({
    executablePath,
    args: [
      '-r',
      preload,
      '--password-store=basic',
      '--use-mock-keychain',
      repoRoot,
      // macOS: no saved-window recovery dialog after a killed copy.
      ...(process.platform === 'darwin' ? ['-ApplePersistenceIgnoreState', 'YES'] : [])
    ],
    env: rigEnv({ userDataDir, outDir, spans, extraEnv }),
    timeout: 180_000
  })
  const child = app.process()
  appendPidLog(pidLog, { label, kind: 'app', pid: child.pid })
  const stderr = []
  const startup = []
  child.stderr?.on('data', (chunk) => {
    for (const line of String(chunk).split('\n').filter(Boolean)) {
      stderr.push(line)
      stderr.splice(0, Math.max(0, stderr.length - 400))
      const match = /\[startup\] (\S+) t=(\d+)/.exec(line)
      if (match) {
        startup.push({ event: match[1], t: Number(match[2]), arrivedMs: Date.now() - launchedAt })
      }
    }
  })
  // Electron main's own PID: on Windows the launched child is a cmd.exe wrapper around it.
  let mainPid = null
  let closing = null
  const closeOnce = async ({ keepDaemon = false } = {}) => {
    await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 30_000))])
    if (child.exitCode === null && child.signalCode === null) {
      process.kill(child.pid, 'SIGKILL')
      appendPidLog(pidLog, { label, kind: 'app-killed', pid: child.pid })
    }
    if (mainPid && mainPid !== child.pid && isAlive(mainPid)) {
      process.kill(mainPid, 'SIGKILL')
      appendPidLog(pidLog, { label, kind: 'app-main-killed', pid: mainPid })
    }
    if (!keepDaemon) {
      const daemons = readDaemonPids(userDataDir)
      await stopDaemons(userDataDir)
      appendPidLog(pidLog, { label, kind: 'daemons-stopped', pids: daemons })
    }
  }
  const close = (options) => {
    closing ??= closeOnce(options)
    return closing
  }
  try {
    const page = await waitForAppWindow(app, { label, userDataDir, outDir, stderrTail: stderr })
    mainPid = await app.evaluate(() => process.pid)
    appendPidLog(pidLog, { label, kind: 'app-main', pid: mainPid })
    // A/B for the silent gaps: lift the hidden copy's timer-coalescing and throughput tiers to a frontmost app's,
    // without showing a window or taking focus. Records the main thread's priority before and after.
    if (process.platform === 'darwin' && process.env.ORCA_OFFMAIN_RIG_TIERS === '0') {
      const before = mainThreadPriority(mainPid)
      execFileSync('taskpolicy', ['-t', '0', '-l', '0', '-p', String(mainPid)])
      appendPidLog(pidLog, {
        label,
        kind: 'tiers-raised',
        pid: mainPid,
        before,
        after: mainThreadPriority(mainPid)
      })
    }
    const daemons = readDaemonPids(userDataDir)
    appendPidLog(pidLog, { label, kind: 'daemons', pids: daemons })
    return {
      app,
      page,
      close,
      child,
      mainPid,
      stderr,
      startup,
      launchedAt,
      daemonPids: () => readDaemonPids(userDataDir)
    }
  } catch (error) {
    await close()
    throw error
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** macOS: the main thread's scheduling priority as ps -M shows it (47 for a frontmost app's UI thread). */
export function mainThreadPriority(pid) {
  try {
    const row = execFileSync('ps', ['-M', '-p', String(pid)], { encoding: 'utf8' }).split('\n')[1]
    return row.trim().split(/\s+/)[5]
  } catch {
    return null
  }
}

/** Owner-approved frontmost A/B only: shows the copy's window and makes the app active. */
export async function activateRigApp(app) {
  await app.evaluate(({ app: electronApp, BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win?.show()
    electronApp.focus({ steal: true })
    win?.focus()
  })
}
