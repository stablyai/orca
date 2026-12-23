// Drive per-user oneClick NSIS /S install/update/uninstall. Discover Orca.exe under Programs with case tolerance; install directory casing varies.

import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { assertWin32 } from './platform-guard.mjs'
import { runCommandSync } from './powershell-runner.mjs'

const PRODUCT_NAME = 'Orca'
const EXE_NAME = 'Orca.exe'

/** Programs root that per-user oneClick NSIS installs into. */
function programsRoot() {
  const localAppData =
    process.env.LOCALAPPDATA ?? path.join(process.env.USERPROFILE ?? '', 'AppData', 'Local')
  return path.join(localAppData, 'Programs')
}

// Resolve local installer or download its GitHub release with one gh call.
export function resolveInstaller({ localPath, releaseTag, assetPattern }) {
  if (localPath) {
    if (!existsSync(localPath)) {
      throw new Error(`Installer not found: ${localPath}`)
    }
    return path.resolve(localPath)
  }
  if (!releaseTag) {
    throw new Error('resolveInstaller: neither localPath nor releaseTag provided')
  }
  const outDir = mkdtempSync(path.join(tmpdir(), 'orca-e2e-installer-'))
  const result = spawnSync(
    'gh',
    ['release', 'download', releaseTag, '--pattern', assetPattern, '--dir', outDir],
    { encoding: 'utf8' }
  )
  if (result.status !== 0) {
    throw new Error(
      `gh release download ${releaseTag} failed (exit ${result.status}): ${result.stderr || result.stdout}`
    )
  }
  const found = findSetupExe(outDir)
  if (!found) {
    throw new Error(`No installer matching "${assetPattern}" in downloaded release ${releaseTag}`)
  }
  return found
}

function findSetupExe(dir) {
  const { stdout } = runCommandSync(
    `Get-ChildItem -Path '${dir}' -Filter '*.exe' -Recurse -ErrorAction SilentlyContinue | ` +
      `Select-Object -First 1 -ExpandProperty FullName`
  )
  const line = stdout.trim().split('\n')[0]?.trim()
  return line && existsSync(line) ? line : null
}

// Poll installed exe/version because installer exit can precede copy completion.
// Optional isolated /D=<path> must be the final unquoted argv and spaces-free, validated upstream.
// updated: simulate a new native handoff (--updated --orca-update-handoff /S), minus --force-run, which would
// launch the app with the runner's real profile; the harness relaunches it itself.
export function silentInstall(
  setupExe,
  { timeoutMs = 180_000, installDir = null, updated = false } = {}
) {
  assertWin32('silentInstall')
  if (!existsSync(setupExe)) {
    throw new Error(`Installer not found: ${setupExe}`)
  }
  // /S is the NSIS silent switch; the electron-builder oneClick installer needs
  // no other flags for a per-user install. /D, when present, MUST be last.
  const args = updated ? ['--updated', '--orca-update-handoff', '/S'] : ['/S']
  if (installDir) {
    args.push(`/D=${String(installDir)}`)
  }
  const proc = spawnSync(setupExe, args, { encoding: 'utf8' })
  if (proc.error) {
    throw new Error(`Failed to launch installer ${setupExe}: ${proc.error.message}`)
  }
  console.log(
    `[win-update-e2e] installer ${path.basename(setupExe)} ${args.join(' ')} exit=${proc.status}`
  )

  if (proc.status !== 0) {
    throw new Error(`Installer ${path.basename(setupExe)} exited with code ${proc.status}`)
  }

  // Wait for matching new version on update; the old exe’s presence does not prove copy completion.
  const targetVersion = getExeVersion(setupExe)
  const exePath = waitForInstalledExe(timeoutMs, installDir, targetVersion)
  if (!exePath && locateInstalledExe(installDir)) {
    // Report both versions when a mismatched exe exists, distinguishing comparison failure from missing output.
    const found = locateInstalledExe(installDir)
    throw new Error(
      `Installed ${EXE_NAME} exists at ${found} but its version ` +
        `(${getInstalledAppVersion(found)}) never matched the installer's (${targetVersion}) within ${timeoutMs}ms`
    )
  }
  if (!exePath) {
    const where = installDir ?? programsRoot()
    throw new Error(`Installed ${EXE_NAME} did not appear under ${where} within ${timeoutMs}ms`)
  }
  return { exePath, version: getInstalledAppVersion(exePath) }
}

// Compare numeric major.minor.patch: setup full semver and installed four-part versions never compare equal as strings (runs 28898246592/28981670571).
// Prerelease-only changes remain invisible; daemon/session survival assertions do not depend on this gate.
function normalizeExeVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version ?? '')
  return match ? `${match[1]}.${match[2]}.${match[3]}` : null
}

function waitForInstalledExe(timeoutMs, installDir = null, expectedVersion = null) {
  const deadline = Date.now() + timeoutMs
  const expected = normalizeExeVersion(expectedVersion)
  while (Date.now() < deadline) {
    const exe = locateInstalledExe(installDir)
    // Skip unparseable version gates rather than wait forever; retain presence check.
    if (exe && (!expected || normalizeExeVersion(getInstalledAppVersion(exe)) === expected)) {
      return exe
    }
    sleepSync(1000)
  }
  return null
}

// Use fixed isolated installDir/Orca.exe or case-tolerant per-user Programs discovery.
export function locateInstalledExe(installDir = null) {
  if (installDir) {
    const exe = path.join(installDir, EXE_NAME)
    return existsSync(exe) ? exe : null
  }
  const root = programsRoot()
  if (!existsSync(root)) {
    return null
  }
  const { stdout } = runCommandSync(
    `Get-ChildItem -Path '${root}' -Directory -ErrorAction SilentlyContinue | ` +
      `ForEach-Object { Join-Path $_.FullName '${EXE_NAME}' } | ` +
      `Where-Object { Test-Path $_ } | Select-Object -First 1`
  )
  const line = stdout.trim().split('\n')[0]?.trim()
  return line && existsSync(line) ? line : null
}

/** Read the ProductVersion string from an exe's version resource. */
export function getExeVersion(exePath) {
  const { stdout } = runCommandSync(`(Get-Item '${exePath}').VersionInfo.ProductVersion`)
  return stdout.trim() || null
}

/**
 * Read the full installed app version from the unpacked CLI package metadata (which carries the
 * exact patch version even when Orca.exe's PE FileVersion/ProductVersion is pinned to major.minor).
 */
export function getInstalledAppVersion(exePath) {
  const metadataPath = path.join(
    path.dirname(exePath),
    'resources',
    'app.asar.unpacked',
    'out',
    'package.json'
  )
  try {
    const parsed = JSON.parse(readFileSync(metadataPath, 'utf8'))
    if (typeof parsed?.version === 'string' && parsed.version.trim().length > 0) {
      return parsed.version.trim()
    }
  } catch {
    // Fall back to the PE version resource for older installs without unpacked metadata.
  }
  return getExeVersion(exePath)
}

/**
 * Silently uninstall the test install at an EXPLICIT directory via its
 * NSIS-generated uninstaller. Best-effort: returns false if no uninstaller is
 * found rather than throwing, so teardown never masks the real assertion result.
 *
 * SAFETY: `installDir` is REQUIRED and must be the exact directory the harness
 * installed into this run — there is deliberately no scan-and-discover fallback,
 * because a `null` default once made this function locate and uninstall the
 * developer's REAL Orca. It additionally refuses to run against the default
 * per-user install location unless `allowDefaultLocation` is explicitly set (only
 * the owns-the-install non-isolated teardown may do so).
 */
export function silentUninstall(installDir, { allowDefaultLocation = false } = {}) {
  assertWin32('silentUninstall')
  if (typeof installDir !== 'string' || installDir.trim() === '') {
    throw new Error('silentUninstall requires an explicit install directory (no scan fallback)')
  }
  const resolved = path.resolve(installDir)
  if (!allowDefaultLocation && pathsEqual(resolved, path.join(programsRoot(), PRODUCT_NAME))) {
    throw new Error(
      `Refusing to uninstall the default install location "${resolved}" — this is where a ` +
        `developer's REAL Orca lives. Isolated mode must target a separate --install-dir.`
    )
  }
  const exe = path.join(resolved, EXE_NAME)
  if (!existsSync(exe)) {
    return false
  }
  const exeDir = resolved
  const uninstaller = path.join(exeDir, `Uninstall ${PRODUCT_NAME}.exe`)
  if (!existsSync(uninstaller)) {
    return false
  }
  // NSIS uninstallers must be run from a copy (they relocate themselves); _?=
  // forces synchronous, in-place uninstall so we can assert completion.
  spawnSync(uninstaller, ['/S', `_?=${exeDir}`], { encoding: 'utf8' })
  sleepSync(2000)
  return !existsSync(exe)
}

/** Case-insensitive path equality after trailing-separator normalization. */
function pathsEqual(a, b) {
  const norm = (p) =>
    path
      .resolve(p)
      .replace(/[\\/]+$/, '')
      .toLowerCase()
  return norm(a) === norm(b)
}

function sleepSync(ms) {
  // Blocking sleep via Atomics keeps install polling simple and synchronous.
  const sab = new Int32Array(new SharedArrayBuffer(4))
  Atomics.wait(sab, 0, 0, ms)
}
