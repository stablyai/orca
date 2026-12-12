// Windows install, updater-cache, process, and canonical CI userData helpers for the bridge E2E harness.

import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { parse as parseYaml } from 'yaml'

const DEFAULT_INSTALL_DIR = path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Orca')
const DEFAULT_EXE_PATH = path.join(DEFAULT_INSTALL_DIR, 'Orca.exe')
const DEFAULT_UNINSTALLER_PATH = path.join(DEFAULT_INSTALL_DIR, 'Uninstall Orca.exe')
const DEFAULT_APPDATA_USER_DATA_DIR = process.env.APPDATA
  ? path.join(process.env.APPDATA, 'Orca')
  : null

export function getDefaultInstallPaths() {
  return {
    installDir: DEFAULT_INSTALL_DIR,
    exePath: DEFAULT_EXE_PATH,
    uninstallerPath: DEFAULT_UNINSTALLER_PATH
  }
}

/**
 * On disposable GitHub Actions Windows runners, NSIS `StdUtils::ExecShellAsUser` delegates
 * `--force-run` relaunches to `explorer.exe`, which drops Playwright's process-local
 * `ORCA_E2E_USER_DATA_DIR`. Using canonical `%APPDATA%\Orca` on CI (wiped before each case)
 * keeps Launch 1 and the NSIS-relaunched process on the exact same profile, persisted
 * `httpProxyUrl`, marker repo, and `orca-runtime.json`. Never used outside GitHub Actions.
 */
export function resolveCaseUserDataDir(caseDir) {
  if (process.env.GITHUB_ACTIONS === 'true' && DEFAULT_APPDATA_USER_DATA_DIR) {
    return DEFAULT_APPDATA_USER_DATA_DIR
  }
  return path.join(caseDir, 'user-data')
}

export function isCanonicalCiUserDataDir(userDataDir) {
  return Boolean(
    process.env.GITHUB_ACTIONS === 'true' &&
    DEFAULT_APPDATA_USER_DATA_DIR &&
    path.resolve(userDataDir).toLowerCase() ===
      path.resolve(DEFAULT_APPDATA_USER_DATA_DIR).toLowerCase()
  )
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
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

export function removeDirWithRetrySync(dirPath, { maxAttempts = 12, delayMs = 750 } = {}) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      rmSync(dirPath, { recursive: true, force: true })
      return
    } catch (err) {
      const code = err?.code
      if (
        attempt === maxAttempts ||
        (code !== 'EPERM' && code !== 'EBUSY' && code !== 'ENOTEMPTY')
      ) {
        throw err
      }
      if (process.env.GITHUB_ACTIONS === 'true') {
        for (const proc of listOrcaProcesses()) {
          killPidTree(proc.ProcessId)
        }
      }
      const sab = new Int32Array(new SharedArrayBuffer(4))
      Atomics.wait(sab, 0, 0, delayMs)
    }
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
  removeDirWithRetrySync(cacheDir)
  return cacheDir
}

export function seedWarmUpdaterCache(build, installDir = DEFAULT_INSTALL_DIR) {
  const cacheDir = resolveUpdaterCacheDir(installDir)
  removeDirWithRetrySync(cacheDir)
  mkdirSync(cacheDir, { recursive: true })
  copyFileSync(build.installerPath, path.join(cacheDir, 'installer.exe'))
  if (build.blockmapPath && existsSync(build.blockmapPath)) {
    copyFileSync(build.blockmapPath, path.join(cacheDir, 'current.blockmap'))
  }
  return cacheDir
}

export function seedWarmExeWithoutBlockmap(build, installDir = DEFAULT_INSTALL_DIR) {
  const cacheDir = resolveUpdaterCacheDir(installDir)
  removeDirWithRetrySync(cacheDir)
  mkdirSync(cacheDir, { recursive: true })
  copyFileSync(build.installerPath, path.join(cacheDir, 'installer.exe'))
  return cacheDir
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
