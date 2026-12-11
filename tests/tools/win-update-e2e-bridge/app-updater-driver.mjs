// Drives a real NSIS-installed Orca build through Playwright Electron + window.api.updater IPC
// and verifies real NSIS quitAndInstall automatic relaunch directly over Orca's named-pipe RPC.

import { _electron as electron } from '@stablyai/playwright-test'
import { execFileSync, spawn } from 'node:child_process'
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import { parse as parseYaml } from 'yaml'
import {
  buildFreshProfile,
  createSeededRepo,
  seedFreshProfile
} from '../win-update-e2e/onboarding-profile.mjs'
import {
  driveRpcUpdaterInstall,
  readRuntimeMetadata,
  waitForAutoRelaunchedRuntime
} from './runtime-rpc-client.mjs'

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

/** Assert the installed resources/app-update.yml publisherName list matches expectedPublishers exactly. */
export function assertInstalledPublisherNames(
  expectedPublishers,
  installDir = DEFAULT_INSTALL_DIR
) {
  const info = readInstalledAppUpdateYml(installDir)
  if (!info || !info.parsed) {
    throw new Error(`Missing or unreadable installed app-update.yml under ${installDir}`)
  }
  const rawPub = info.parsed.publisherName
  const actual = Array.isArray(rawPub) ? rawPub : rawPub ? [rawPub] : []
  if (JSON.stringify(actual) !== JSON.stringify(expectedPublishers)) {
    throw new Error(
      `Installed app-update.yml publisherName mismatch: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expectedPublishers)}`
    )
  }
  return actual
}

export function resolveUpdaterCacheDir(installDir = DEFAULT_INSTALL_DIR) {
  const appUpdate = readInstalledAppUpdateYml(installDir)
  const dirName = appUpdate?.parsed?.updaterCacheDirName || 'orca-updater'
  return path.join(process.env.LOCALAPPDATA ?? '', dirName)
}

export function listPendingUpdaterFiles(installDir = DEFAULT_INSTALL_DIR) {
  const pendingDir = path.join(resolveUpdaterCacheDir(installDir), 'pending')
  if (!existsSync(pendingDir)) {
    return []
  }
  return readdirSync(pendingDir).filter((name) => !name.startsWith('temp-'))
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

/** Seed warm installer.exe WITHOUT current.blockmap so electron-updater must fetch old+new blockmaps over HTTP. */
export function seedWarmExeWithoutBlockmap(build, installDir = DEFAULT_INSTALL_DIR) {
  const cacheDir = resolveUpdaterCacheDir(installDir)
  rmSync(cacheDir, { recursive: true, force: true })
  mkdirSync(cacheDir, { recursive: true })
  copyFileSync(build.installerPath, path.join(cacheDir, 'installer.exe'))
  return cacheDir
}

export function listOrcaProcesses() {
  const ps = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    'Get-CimInstance Win32_Process | Where-Object { $_.Name -in @("Orca.exe", "orca-windows-setup.exe", "orca-windows-setup-arm64.exe", "Uninstall Orca.exe") } | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine | ConvertTo-Json -Compress'
  ].join('; ')
  try {
    const raw = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8',
      env: { ...process.env, PSModulePath: '' }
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

export async function stopProcessesStartedAfter(baselinePids, { includeNames = null } = {}) {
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

export function readAppLogsFromUserData(userDataDir) {
  const logFile = path.join(userDataDir, 'logs', 'main.log')
  if (!existsSync(logFile)) {
    return []
  }
  try {
    return readFileSync(logFile, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim())
  } catch {
    return []
  }
}

/** Cleanly remove any prior test install and install the target NSIS installer silently. */
export async function cleanInstallBuild(build, { timeoutMs = 180_000 } = {}) {
  const { installDir, exePath, uninstallerPath } = getDefaultInstallPaths()
  const baselinePids = new Set(listOrcaProcesses().map((p) => p.ProcessId))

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
    const uninstallDeadline = Date.now() + 30_000
    while (existsSync(exePath) && Date.now() < uninstallDeadline) {
      await sleep(500)
    }
  }

  rmSync(resolveUpdaterCacheDir(installDir), { recursive: true, force: true })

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
  if (build.publisherName) {
    assertInstalledPublisherNames(build.publisherName, installDir)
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
  markerRepoName = null,
  settingsOverrides = {},
  uiOverrides = {}
}) {
  mkdirSync(userDataDir, { recursive: true })
  const resolvedMarkerName =
    markerRepoName ?? `e2e-marker-${path.basename(path.dirname(userDataDir))}`
  if (seedProfile) {
    const repoDir = path.join(userDataDir, 'marker-repo')
    const seededRepo = {
      ...createSeededRepo(repoDir),
      displayName: resolvedMarkerName
    }
    const base = buildFreshProfile({ repo: seededRepo })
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
    markerRepoName: resolvedMarkerName,
    userDataDir,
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
  return page.evaluate(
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
 * Trigger real quitAndInstall() (either from a Playwright session or directly via named-pipe RPC
 * on an already-automatically-relaunched process), wait for old PID exit + NSIS install + automatic
 * NSIS relaunch, and verify the AUTOMATICALLY RELAUNCHED process directly via orca-runtime.json RPC
 * (new main PID, appVersion, graphStatus=ready, desktopWindowStatus=available, persisted marker repo,
 * exact app-update.yml publisherName, and liveness after 4s). Never kills & replaces with Playwright.
 */
export async function driveQuitAndInstallAndVerify({
  session = null,
  rpcRuntime = null,
  expectedVersion,
  expectedPublishers,
  userDataDir,
  markerRepoName = null,
  timeoutMs = 240_000
}) {
  const { installDir, exePath } = getDefaultInstallPaths()
  const preMeta = readRuntimeMetadata(userDataDir)
  const oldPid = session ? session.mainPid : rpcRuntime.pid
  const oldRuntimeId = rpcRuntime?.runtimeId ?? preMeta?.runtimeId ?? null
  const prePids = new Set(listOrcaProcesses().map((p) => p.ProcessId))

  if (session) {
    await session.page.evaluate(() => window.api.updater.quitAndInstall()).catch(() => {})
  } else if (rpcRuntime) {
    await driveRpcUpdaterInstall(rpcRuntime.metadata, expectedVersion)
  } else {
    throw new Error('driveQuitAndInstallAndVerify requires either session or rpcRuntime')
  }

  const deadline = Date.now() + timeoutMs

  // 1. Wait for old Electron main PID to exit.
  while (isPidAlive(oldPid) && Date.now() < deadline) {
    await sleep(500)
  }
  if (isPidAlive(oldPid)) {
    throw new Error(`Old Orca main PID ${oldPid} did not exit after quitAndInstall()`)
  }
  if (session) {
    session.closeLog()
  }

  // 2. Wait for NSIS installer to finish updating files on disk.
  while (Date.now() < deadline) {
    const installedNow = readInstalledVersion(installDir)
    const live = listOrcaProcesses()
    const installerActive = live.some(
      (p) =>
        !prePids.has(p.ProcessId) &&
        (p.Name === 'orca-windows-setup.exe' || p.Name === 'orca-windows-setup-arm64.exe')
    )
    if (installedNow === expectedVersion && !installerActive) {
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

  const installedPublishers = expectedPublishers
    ? assertInstalledPublisherNames(expectedPublishers, installDir)
    : readInstalledAppUpdateYml(installDir)?.parsed?.publisherName

  // 3. Verify the ACTUAL automatically NSIS-relaunched process directly over orca-runtime.json RPC.
  const remainingMs = Math.max(30_000, deadline - Date.now())
  const relaunched = await waitForAutoRelaunchedRuntime({
    userDataDir,
    oldPid,
    oldRuntimeId,
    expectedVersion,
    expectedExePath: exePath,
    expectedMarkerRepoName: markerRepoName ?? session?.markerRepoName ?? null,
    listOrcaProcesses,
    isPidAlive,
    timeoutMs: remainingMs
  })

  return {
    oldPid,
    relaunchedPid: relaunched.pid,
    relaunchedRuntimeId: relaunched.runtimeId,
    relaunchedAliveAfter4s: relaunched.aliveAfter4s,
    relaunchedGraphStatus: relaunched.status.graphStatus,
    relaunchedWindowStatus: relaunched.status.desktopWindowStatus,
    installedVersion: installedAfter,
    runningVersion: relaunched.status.appVersion,
    installedPublishers,
    appUpdateYml: readInstalledAppUpdateYml(installDir),
    rpcRuntime: relaunched,
    async stopRelaunched() {
      killPidTree(relaunched.pid)
      await stopProcessesStartedAfter(prePids, { includeNames: ['Orca.exe'] })
      await sleep(1_000)
    }
  }
}

export function writeLogExcerpt(filePath, lines) {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, `${lines.join('\n')}\n`, 'utf8')
}
