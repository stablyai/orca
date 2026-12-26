// Refuse unrelated live Orca processes before installer/process work; isolated mode refuses a machine with a registered per-user install.

import path from 'node:path'
import { assertWin32, isElevated } from './platform-guard.mjs'
import { runCommandSync } from './powershell-runner.mjs'
import { captureBaseline } from './window-watch.mjs'
import { locateInstalledExe } from './installer-steps.mjs'
import { findDaemonProcesses } from './daemon-processes.mjs'
import { discoverInstallRegistryState } from './registry-shortcut-backup.mjs'

// Sync with the taskkill /IM names in customUnInstall, config/nsis/orca-installer-hooks.nsh.
const UNINSTALLER_KILLED_IMAGES = new Set(['orca.exe', 'orca-terminal-daemon.exe'])

// Find app processes by excluding daemon-entry.js from Orca.exe command lines.
export function findAppProcesses() {
  const command = [
    `$procs = @(Get-CimInstance Win32_Process -Filter "Name = 'Orca.exe'" -ErrorAction SilentlyContinue |`,
    `  Where-Object { -not ($_.CommandLine -match 'daemon-entry\\.js') })`,
    `$out = @($procs | ForEach-Object {`,
    `  [pscustomobject]@{ pid = $_.ProcessId; commandLine = $_.CommandLine } })`,
    `ConvertTo-Json -InputObject @{ processes = $out } -Depth 4 -Compress`
  ].join('\n')
  // Fail closed on process-query failure rather than assume no user Orca is running.
  const { stdout, stderr, code, error } = runCommandSync(command)
  if (error) {
    throw new Error(`Failed to query Orca app processes: ${error.message}`)
  }
  if (code !== 0) {
    throw new Error(`Failed to query Orca app processes (exit ${code}): ${stderr || stdout}`)
  }
  const trimmed = stdout.trim()
  if (!trimmed) {
    return []
  }
  try {
    const parsed = JSON.parse(trimmed)
    const arr = parsed.processes
    return Array.isArray(arr) ? arr : arr ? [arr] : []
  } catch (parseError) {
    throw new Error(
      `Orca app process query returned invalid JSON: ${parseError.message}\n` +
        `stdout:\n${trimmed}\nstderr:\n${stderr}`
    )
  }
}

/** True if `childPath` is equal to or inside `parentDir` (case-insensitive). */
function isPathUnder(childPath, parentDir) {
  const child = path
    .resolve(childPath)
    .replace(/[\\/]+$/, '')
    .toLowerCase()
  const parent = path
    .resolve(parentDir)
    .replace(/[\\/]+$/, '')
    .toLowerCase()
  return child === parent || child.startsWith(`${parent}\\`)
}

// Return baseline/warnings/existingInstall and write visible-window snapshot.
// Require no running Orca app, no daemon teardown would kill, and explicit consent to overwrite an existing install (scoped to installDir in isolated mode).
export function preflight({
  baselinePath,
  allowExistingInstall = false,
  installDir = null,
  keepInstall = false
}) {
  assertWin32('preflight')
  const warnings = []
  const isolated = Boolean(installDir)

  if (isElevated()) {
    warnings.push(
      'Running elevated. A per-user oneClick install does not need elevation; ' +
        'an elevated run can install to an unexpected profile.'
    )
  }

  if (isolated) {
    // Mirror NSIS uninstallOldVersion: before installing to /D it runs the registered uninstaller
    // against InstallLocation (or the uninstaller's folder), deleting that install and stopping its app.
    // No existsSync check: PowerShell 5.1 stdout uses the OEM code page, so a non-ASCII path can arrive garbled.
    const { uninstallString, installLocation } = discoverInstallRegistryState({ failClosed: true })
    const uninstaller = /"([^"]+)"/.exec(uninstallString ?? '')?.[1]
    const registeredTarget = uninstaller ? installLocation || path.dirname(uninstaller) : null
    if (registeredTarget && !isPathUnder(registeredTarget, installDir)) {
      throw new Error(
        `Refusing to run: a per-user Orca install is registered at ${registeredTarget}. The installer ` +
          `uninstalls it before installing to --install-dir, which deletes it and stops its ` +
          `running app. Run on a machine without a per-user Orca install (a CI runner or VM).`
      )
    }
  }

  // Path never matters: a real uninstall ends Orca by image name, wherever it runs from.
  const appProcesses = findAppProcesses()
  if (appProcesses.length > 0) {
    const listing = appProcesses.map((p) => `  pid ${p.pid}: ${p.commandLine}`).join('\n')
    throw new Error(
      `Refusing to run: ${appProcesses.length} Orca app process(es) are already running that ` +
        `this harness did not start. The test build's uninstaller force-kills every Orca.exe of ` +
        `this user. Close them first:\n${listing}`
    )
  }

  // Scope the existing-install check to the target dir in isolated mode; an
  // install at the default location is left untouched and does not count.
  const existingInstall = isolated ? locateInstalledExe(installDir) : locateInstalledExe()
  if (existingInstall && !allowExistingInstall) {
    throw new Error(
      isolated
        ? `Refusing to run: an install already exists in the isolated target dir ` +
            `${existingInstall}. Pass --allow-existing-install to overwrite it, or point ` +
            `--install-dir at an empty dir.`
        : `Refusing to run: an Orca install already exists at ${existingInstall}. ` +
            `This run would silently OVERWRITE it with the --from/--to versions and ` +
            `leave the --to version installed — destroying a real Orca install on a ` +
            `developer machine. Pass --allow-existing-install to proceed anyway ` +
            `(your prior build will NOT be restored), or uninstall Orca first. Clean ` +
            `machines (CI/VM) never hit this.`
    )
  }
  if (existingInstall && !isolated) {
    warnings.push(
      `--allow-existing-install set: the existing install at ${existingInstall} will be ` +
        `overwritten and the --to version left installed; teardown will NOT uninstall it.`
    )
  } else if (existingInstall) {
    warnings.push(
      `A prior harness install exists in the target dir ${existingInstall}; it will be ` +
        `overwritten and cleaned up at teardown (isolated mode owns the test dir).`
    )
  }

  const existingDaemons = findDaemonProcesses()
  const teardownUninstalls = isolated || (!keepInstall && !existingInstall)
  const uninstallerKills = teardownUninstalls
    ? existingDaemons.filter((d) => UNINSTALLER_KILLED_IMAGES.has(d.name.toLowerCase()))
    : []
  if (uninstallerKills.length > 0) {
    const listing = uninstallerKills.map((d) => `  pid ${d.pid}: ${d.commandLine}`).join('\n')
    throw new Error(
      `Refusing to run: ${uninstallerKills.length} Orca terminal daemon(s) are already running ` +
        `that this harness did not start. Teardown uninstalls the test build, and its uninstaller ` +
        `force-kills them and their terminals. Stop them first, or run on a CI runner or VM:\n${listing}`
    )
  }
  if (existingDaemons.length > 0) {
    warnings.push(
      `${existingDaemons.length} pre-existing daemon process(es) found on this machine ` +
        `(pids: ${existingDaemons.map((d) => d.pid).join(', ')}). The run uses an isolated ` +
        `userData dir, so its daemon is tracked by scope and will not collide.`
    )
  }

  const baseline = captureBaseline(baselinePath)
  return { baseline, warnings, existingInstall }
}
