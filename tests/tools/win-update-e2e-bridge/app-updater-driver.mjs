// Drives a real NSIS-installed Orca build through Playwright Electron + window.api.updater IPC,
// records every [autoUpdater] and [updater] main-process log line, and verifies real NSIS quitAndInstall relaunch.

import { _electron as electron } from '@stablyai/playwright-test'
import { execFileSync, spawn } from 'node:child_process'
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import { parse as parseYaml } from 'yaml'
import { buildFreshProfile, seedFreshProfile } from '../win-update-e2e/onboarding-profile.mjs'

const DEFAULT_INSTALL_DIR = path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Orca')
const DEFAULT_EXE_PATH = path.join(DEFAULT_INSTALL_DIR, 'Orca.exe')
const DEFAULT_UNINSTALLER_PATH = path.join(DEFAULT_INSTALL_DIR, 'Uninstall Orca.exe')

export function getDefaultInstallPaths() {
  return {
    installDir: DEFAULT_INSTALL_DIR,
    exePath: DEFAULT_EXE_PATH,
    uninstallerPath: DEFAULT_UNINSTALLER_PATH
  }
}

export function readInstalledVersion(installDir = DEFAULT_INSTALL_DIR) {
  const pkgPath = path.join(installDir, 'resources', 'app.asar.unpacked', 'out', 'package.json')
  if (!existsSync(pkgPath)) {
    return null
  }
  try {
    return JSON.parse(readFileSync(pkgPath, 'utf8')).version ?? null
  } catch {
    return null
  }
}

export function readInstalledAppUpdateYml(installDir = DEFAULT_INSTALL_DIR) {
  const ymlPath = path.join(installDir, 'resources', 'app-update.yml')
  if (!existsSync(ymlPath)) {
    return null
  }
  const raw = readFileSync(ymlPath, 'utf8')
  return { raw, parsed: parseYaml(raw) }
}

export function resolveUpdaterCacheDir(installDir = DEFAULT_INSTALL_DIR) {
  const appUpdate = readInstalledAppUpdateYml(installDir)
  const dirName = appUpdate?.parsed?.updaterCacheDirName || 'orca-updater'
  return path.join(process.env.LOCALAPPDATA ?? '', dirName)
}

export function clearUpdaterCache(installDir = DEFAULT_INSTALL_DIR) {
  const cacheDir = resolveUpdaterCacheDir(installDir)
  rmSync(cacheDir, { recursive: true, force: true })
  return cacheDir
}

export function seedWarmUpdaterCache(build, installDir = DEFAULT_INSTALL_DIR) {
  const cacheDir = resolveUpdaterCacheDir(installDir)
  rmSync(cacheDir, { recursive: true, force: true })
  mkdirSync(cacheDir, { recursive: true })
  copyFileSync(build.installerPath, path.join(cacheDir, 'installer.exe'))
  if (build.blockmapPath && existsSync(build.blockmapPath)) {
    copyFileSync(build.blockmapPath, path.join(cacheDir, 'current.blockmap'))
  }
  return cacheDir
}

export function listOrcaProcesses() {
  const ps = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    'Get-CimInstance Win32_Process | Where-Object { $_.Name -in @("Orca.exe", "orca-windows-setup.exe", "orca-windows-setup-arm64.exe", "Uninstall Orca.exe") } | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine | ConvertTo-Json -Compress'
  ].join('; ')
  try {
    const raw = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8'
    }).trim()
    if (!raw) {
      return []
    }
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : [parsed]
  } catch {
    return []
  }
}

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export function killPidTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return
  }
  try {
    execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' })
  } catch {
    // Already exited.
  }
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function stopProcessesStartedAfter(baselinePids, { includeNames = null } = {}) {
  const current = listOrcaProcesses()
  for (const proc of current) {
    if (baselinePids.has(proc.ProcessId)) {
      continue
    }
    if (includeNames && !includeNames.includes(proc.Name)) {
      continue
    }
    killPidTree(proc.ProcessId)
  }
}

/** Cleanly remove any prior test install and install the target NSIS installer silently. */
export async function cleanInstallBuild(build, { timeoutMs = 180_000 } = {}) {
  const { installDir, exePath, uninstallerPath } = getDefaultInstallPaths()
  const baselinePids = new Set(listOrcaProcesses().map((p) => p.ProcessId))

  // Uninstall prior test install if present on this disposable runner.
  if (existsSync(uninstallerPath)) {
    await new Promise((resolve, reject) => {
      const child = spawn(uninstallerPath, ['/S'], { stdio: 'ignore', windowsHide: true })
      const timer = setTimeout(() => {
        killPidTree(child.pid)
        reject(new Error(`Silent uninstall timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
      child.once('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
    })
    // Wait briefly for uninstaller cleanup of %LOCALAPPDATA%\Programs\Orca.
    const uninstallDeadline = Date.now() + 30_000
    while (existsSync(exePath) && Date.now() < uninstallDeadline) {
      await sleep(500)
    }
  }

  rmSync(resolveUpdaterCacheDir(installDir), { recursive: true, force: true })

  // Run silent NSIS install.
  await new Promise((resolve, reject) => {
    const child = spawn(build.installerPath, ['/S'], { stdio: 'ignore', windowsHide: true })
    const timer = setTimeout(() => {
      killPidTree(child.pid)
      reject(new Error(`Silent install of ${build.version} timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    child.once('exit', (code) => {
      clearTimeout(timer)
      if (code !== 0) {
        reject(new Error(`Silent install of ${build.version} exited with code ${code}`))
      } else {
        resolve()
      }
    })
    child.once('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
  })

  // oneClick NSIS may auto-launch Orca.exe after /S; stop only newly spawned Orca processes so
  // the test harness controls the initial launch with HTTPS_PROXY and ORCA_E2E_USER_DATA_DIR.
  const pollDeadline = Date.now() + 12_000
  while (Date.now() < pollDeadline) {
    const spawned = listOrcaProcesses().filter(
      (p) => !baselinePids.has(p.ProcessId) && p.Name === 'Orca.exe'
    )
    if (spawned.length > 0) {
      await stopProcessesStartedAfter(baselinePids, { includeNames: ['Orca.exe'] })
      break
    }
    await sleep(500)
  }

  if (!existsSync(exePath)) {
    throw new Error(`Expected installed Orca.exe at ${exePath} after silent install`)
  }
  const installedVersion = readInstalledVersion(installDir)
  if (installedVersion !== build.version) {
    throw new Error(
      `Installed version mismatch after clean install: expected ${build.version}, got ${installedVersion}`
    )
  }
  return {
    installDir,
    exePath,
    installedVersion,
    appUpdateYml: readInstalledAppUpdateYml(installDir)
  }
}

/** Launch the installed Orca app under Playwright Electron pointed at the local HTTPS MITM proxy. */
export async function launchOrcaForUpdater({
  exePath = DEFAULT_EXE_PATH,
  userDataDir,
  proxyUrl,
  logPath,
  seedProfile = true,
  settingsOverrides = {},
  uiOverrides = {}
}) {
  mkdirSync(userDataDir, { recursive: true })
  if (seedProfile) {
    const base = buildFreshProfile()
    const merged = {
      ...base,
      settings: {
        ...base.settings,
        automaticUpdateMode: 'manual',
        httpProxyUrl: proxyUrl,
        httpProxyBypassRules: 'localhost;127.0.0.1',
        ...settingsOverrides
      },
      ...(Object.keys(uiOverrides).length > 0 ? { ui: uiOverrides } : {})
    }
    seedFreshProfile(userDataDir, merged)
  }

  const requestedHome = path.join(userDataDir, 'home')
  mkdirSync(requestedHome, { recursive: true })
  const isolatedHome = realpathSync.native(requestedHome)

  const {
    ELECTRON_RUN_AS_NODE: _dropRunAsNode,
    CODEX_HOME: _dropCodexHome,
    ORCA_CODEX_HOME: _dropOrcaCodexHome,
    ...cleanEnv
  } = process.env
  void _dropRunAsNode
  void _dropCodexHome
  void _dropOrcaCodexHome

  const app = await electron.launch({
    executablePath: exePath,
    args: [],
    env: {
      ...cleanEnv,
      ORCA_E2E_USER_DATA_DIR: userDataDir,
      ORCA_BACKGROUND_LAUNCH: '1',
      HOME: isolatedHome,
      USERPROFILE: isolatedHome,
      ORCA_E2E_HOME_DIR: isolatedHome,
      HTTP_PROXY: proxyUrl,
      HTTPS_PROXY: proxyUrl,
      NO_PROXY: 'localhost,127.0.0.1'
    }
  })

  mkdirSync(path.dirname(logPath), { recursive: true })
  const logStream = createWriteStream(logPath, { flags: 'a' })
  const logLines = []
  const captureChunk = (streamLabel, chunk) => {
    const text = chunk.toString('utf8')
    logStream.write(text)
    for (const line of text.split(/\r?\n/)) {
      if (line.trim()) {
        logLines.push(`[${streamLabel}] ${line}`)
      }
    }
  }
  const proc = app.process()
  proc?.stdout?.on('data', (chunk) => captureChunk('stdout', chunk))
  proc?.stderr?.on('data', (chunk) => captureChunk('stderr', chunk))

  let page
  try {
    page = await app.firstWindow({ timeout: 120_000 })
    await page.waitForLoadState('domcontentloaded')
    // Wait until preload window.api.updater is available.
    await page.waitForFunction(() => Boolean(window.api?.updater?.getVersion), null, {
      timeout: 60_000
    })
  } catch (err) {
    const pid = proc?.pid
    if (pid) {
      killPidTree(pid)
    }
    logStream.end()
    throw err
  }

  const mainPid = await app.evaluate(() => process.pid)
  const runningVersion = await page.evaluate(() => window.api.updater.getVersion())

  return {
    app,
    page,
    mainPid,
    runningVersion,
    logLines,
    closeLog() {
      logStream.end()
    }
  }
}

export async function closeOrcaSession(session) {
  if (!session) {
    return
  }
  try {
    await Promise.race([
      session.app.close(),
      sleep(10_000).then(() => {
        throw new Error('close timeout')
      })
    ])
  } catch {
    killPidTree(session.mainPid)
  } finally {
    session.closeLog()
  }
}

/** Invoke window.api.updater.check(options) and wait for a terminal check outcome. */
export async function driveUpdaterCheck(page, options = undefined, timeoutMs = 90_000) {
  const result = await page.evaluate(
    ({ opts, timeout }) =>
      new Promise((resolve) => {
        const events = []
        let settled = false
        let sawChecking = false
        const finish = (timedOut, status) => {
          if (settled) {
            return
          }
          settled = true
          clearTimeout(timer)
          unsubscribe()
          resolve({ timedOut, status, events })
        }
        const unsubscribe = window.api.updater.onStatus((status) => {
          events.push({ ts: Date.now(), status })
          if (status.state === 'checking') {
            sawChecking = true
            return
          }
          if (
            sawChecking &&
            (status.state === 'available' ||
              status.state === 'not-available' ||
              status.state === 'downloaded' ||
              status.state === 'error')
          ) {
            finish(false, status)
          }
        })
        const timer = setTimeout(async () => {
          const current = await window.api.updater.getStatus().catch(() => null)
          finish(true, current)
        }, timeout)

        window.api.updater
          .check(opts)
          .then(async () => {
            // Immediate synchronous returns (e.g. same-version pinned check) may settle before onStatus fires.
            const current = await window.api.updater.getStatus().catch(() => null)
            if (
              !settled &&
              current &&
              (current.state === 'available' ||
                current.state === 'not-available' ||
                current.state === 'downloaded' ||
                current.state === 'error')
            ) {
              if (sawChecking || events.length > 0) {
                finish(false, current)
              }
            }
          })
          .catch((err) => {
            finish(false, { state: 'error', message: String(err?.message ?? err) })
          })
      }),
    { opts: options, timeout: timeoutMs }
  )
  return result
}

/** Invoke window.api.updater.download() and wait for downloaded or error. */
export async function driveUpdaterDownload(page, timeoutMs = 240_000) {
  return page.evaluate(
    ({ timeout }) =>
      new Promise((resolve) => {
        const events = []
        let settled = false
        const finish = (timedOut, status) => {
          if (settled) {
            return
          }
          settled = true
          clearTimeout(timer)
          unsubscribe()
          resolve({ timedOut, status, events })
        }
        const unsubscribe = window.api.updater.onStatus((status) => {
          events.push({ ts: Date.now(), status })
          if (status.state === 'downloaded' || status.state === 'error') {
            finish(false, status)
          }
        })
        const timer = setTimeout(async () => {
          const current = await window.api.updater.getStatus().catch(() => null)
          finish(true, current)
        }, timeout)

        window.api.updater.download().catch((err) => {
          finish(false, { state: 'error', message: String(err?.message ?? err) })
        })
      }),
    { timeout: timeoutMs }
  )
}

/**
 * Trigger real quitAndInstall(), wait for old app exit, NSIS install completion,
 * and automatic NSIS relaunch of the new Orca.exe, then launch Playwright against the updated app
 * to assert app.getVersion() === expectedVersion.
 */
export async function driveQuitAndInstallAndVerify({
  session,
  expectedVersion,
  userDataDir,
  proxyUrl,
  relaunchLogPath,
  screenshotPath = null,
  timeoutMs = 240_000
}) {
  const { installDir, exePath } = getDefaultInstallPaths()
  const oldPid = session.mainPid
  const prePids = new Set(listOrcaProcesses().map((p) => p.ProcessId))

  // Trigger real updater quitAndInstall; ignore IPC disconnect as the app exits.
  await session.page.evaluate(() => window.api.updater.quitAndInstall()).catch(() => {})

  const deadline = Date.now() + timeoutMs

  // 1. Wait for old Electron main PID to exit.
  while (isPidAlive(oldPid) && Date.now() < deadline) {
    await sleep(500)
  }
  if (isPidAlive(oldPid)) {
    throw new Error(`Old Orca main PID ${oldPid} did not exit after quitAndInstall()`)
  }
  session.closeLog()

  // 2. Wait for NSIS installer to finish updating files AND auto-relaunch a new Orca.exe.
  let relaunchedProc = null
  while (Date.now() < deadline) {
    const installedNow = readInstalledVersion(installDir)
    const live = listOrcaProcesses()
    const installerActive = live.some(
      (p) =>
        !prePids.has(p.ProcessId) &&
        (p.Name === 'orca-windows-setup.exe' || p.Name === 'orca-windows-setup-arm64.exe')
    )
    const newOrca = live.find(
      (p) =>
        !prePids.has(p.ProcessId) &&
        p.Name === 'Orca.exe' &&
        p.ExecutablePath &&
        path.normalize(p.ExecutablePath).toLowerCase() === path.normalize(exePath).toLowerCase()
    )
    if (installedNow === expectedVersion && newOrca && !installerActive) {
      relaunchedProc = newOrca
      break
    }
    await sleep(1_000)
  }

  const installedAfter = readInstalledVersion(installDir)
  if (installedAfter !== expectedVersion) {
    throw new Error(
      `Post-quitAndInstall version on disk mismatch: expected ${expectedVersion}, got ${installedAfter}`
    )
  }
  if (!relaunchedProc) {
    throw new Error(
      `NSIS did not relaunch Orca.exe at ${exePath} within ${timeoutMs}ms (disk version is ${installedAfter})`
    )
  }

  // Give the relaunched process 4 seconds to prove it stays alive without immediate crash, then stop only our new PIDs.
  await sleep(4_000)
  const relaunchedAliveAfter4s = isPidAlive(relaunchedProc.ProcessId)
  await stopProcessesStartedAfter(prePids, { includeNames: ['Orca.exe'] })
  await sleep(1_000)

  // 3. Re-open the updated installed Orca via Playwright Electron to assert live app.getVersion() and allow chained hops.
  const nextSession = await launchOrcaForUpdater({
    exePath,
    userDataDir,
    proxyUrl,
    logPath: relaunchLogPath,
    seedProfile: false
  })
  if (screenshotPath) {
    mkdirSync(path.dirname(screenshotPath), { recursive: true })
    await nextSession.page.screenshot({ path: screenshotPath, fullPage: false }).catch(() => {})
  }
  if (nextSession.runningVersion !== expectedVersion) {
    await closeOrcaSession(nextSession)
    throw new Error(
      `Relaunched app.getVersion() mismatch: expected ${expectedVersion}, got ${nextSession.runningVersion}`
    )
  }
  return {
    oldPid,
    relaunchedPid: relaunchedProc.ProcessId,
    relaunchedAliveAfter4s,
    installedVersion: installedAfter,
    runningVersion: nextSession.runningVersion,
    appUpdateYml: readInstalledAppUpdateYml(installDir),
    session: nextSession
  }
}

export function writeLogExcerpt(filePath, lines) {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, `${lines.join('\n')}\n`, 'utf8')
}
