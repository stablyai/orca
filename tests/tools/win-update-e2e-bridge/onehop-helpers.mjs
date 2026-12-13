// Shared helpers for the Windows signing-bridge one-hop E2E cases.

import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  buildFreshProfile,
  createSeededRepo,
  seedFreshProfile
} from '../win-update-e2e/onboarding-profile.mjs'
import {
  assertInstalledPublisherNames,
  cleanInstallBuild,
  clearUpdaterCache,
  closeOrcaSession,
  driveUpdaterCheck,
  driveUpdaterDownload,
  getDefaultInstallPaths,
  isPidAlive,
  launchOrcaForUpdater,
  sleep
} from './app-updater-driver.mjs'
import { readRuntimeMetadata } from './runtime-rpc-client.mjs'
import {
  assert,
  assertSignatureVerificationRan,
  extractUpdaterLogs,
  makeReleaseEntry,
  manifestNamesForArch
} from './scenario-runner.mjs'
import {
  isCanonicalCiUserDataDir,
  killPidTree,
  listOrcaProcesses,
  removeDirWithRetrySync
} from './win-install-utils.mjs'

export const FINISHING_WINDOW_TITLE = 'Orca Setup'
export const ONEHOP_STATE_FILE = 'windows-bridge-onehop-state.json'
const ORIGIN_FILE_REL = path.join('resources', 'windows-update-origin.txt')

export function readOneHopStateFile(userDataDir) {
  const filePath = path.join(userDataDir, ONEHOP_STATE_FILE)
  if (!existsSync(filePath)) {
    return null
  }
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

export function readInstalledOriginVersion(installDir = getDefaultInstallPaths().installDir) {
  const originPath = path.join(installDir, ORIGIN_FILE_REL)
  if (!existsSync(originPath)) {
    return null
  }
  return readFileSync(originPath, 'utf8').trim()
}

export function buildCustomManifest(templateManifest, { version, exeName, sha512, size }) {
  let yml = templateManifest
  if (version) {
    yml = yml.replace(/^version: .+$/m, `version: ${version}`)
  }
  yml = yml.replace(/^(\s*)sha512: [^\r\n]+(\r?)$/gm, `$1sha512: ${sha512}$2`)
  yml = yml.replace(/^(\s*)size: \d+(\r?)$/gm, `$1size: ${size}$2`)
  yml = yml.replace(/^(\s*)blockMapSize: \d+\r?\n?/gm, '')
  if (exeName) {
    yml = yml.replace(/^(\s*-\s*url:\s*)[^\r\n]+(\r?)$/m, `$1${exeName}$2`)
    yml = yml.replace(/^(path:\s*)[^\r\n]+(\r?)$/m, `$1${exeName}$2`)
  }
  return yml
}

function seedProxyProfile(userDataDir, proxyUrl, markerRepoName) {
  if (isCanonicalCiUserDataDir(userDataDir) && existsSync(userDataDir)) {
    removeDirWithRetrySync(userDataDir)
  }
  mkdirSync(userDataDir, { recursive: true })
  const repoDir = path.join(userDataDir, 'marker-repo')
  const seededRepo = { ...createSeededRepo(repoDir), displayName: markerRepoName }
  const base = buildFreshProfile({ repo: seededRepo })
  seedFreshProfile(userDataDir, {
    ...base,
    settings: {
      ...base.settings,
      automaticUpdateMode: 'notify',
      httpProxyUrl: proxyUrl,
      httpProxyBypassRules: 'localhost;127.0.0.1'
    }
  })
}

export async function triggerPreBridgeToBridgeUpgrade({
  startBuild,
  bridgeBuild,
  targetBuild,
  arch,
  proxy,
  caseDir,
  userDataDir,
  markerRepoName,
  useRealHop1,
  frozen,
  postHop1Scenario,
  silentHop1 = true
}) {
  const { legacy } = manifestNamesForArch(arch)
  await cleanInstallBuild(startBuild)
  assertInstalledPublisherNames(startBuild.publisherName)
  clearUpdaterCache()

  if (!useRealHop1) {
    seedProxyProfile(userDataDir, proxy.proxyUrl, markerRepoName)
    proxy.setScenario(postHop1Scenario)
    // Non-silent matches a manual Update click in the old app: the NSIS Installing window shows.
    const installerArgs = silentHop1
      ? ['--updated', '/S', '--force-run']
      : ['--updated', '--force-run']
    const child = spawn(bridgeBuild.installerPath, installerArgs, {
      stdio: 'ignore',
      detached: true,
      windowsHide: silentHop1
    })
    child.unref()
    return { oldPid: -1, oldRuntimeId: null, hop1Logs: [] }
  }

  proxy.setScenario({
    releases: [
      makeReleaseEntry(targetBuild, arch, {
        includeBridge: true,
        includeLegacy: true,
        legacyManifestOverride: frozen.frozenYaml,
        publishedAt: new Date(Date.now() - 5 * 24 * 3600_000).toISOString()
      }),
      makeReleaseEntry(bridgeBuild, arch, {
        tagOverride: frozen.frozenBridgeTag,
        includeBridge: true,
        includeLegacy: true,
        publishedAt: new Date(Date.now() - 10 * 24 * 3600_000).toISOString()
      }),
      makeReleaseEntry(startBuild, arch, {
        tagOverride: startBuild.tag,
        includeBridge: false,
        includeLegacy: true,
        publishedAt: new Date(Date.now() - 20 * 24 * 3600_000).toISOString()
      })
    ]
  })

  const hop1Session = await launchOrcaForUpdater({
    userDataDir,
    proxyUrl: proxy.proxyUrl,
    logPath: path.join(caseDir, 'hop1-main.log'),
    seedProfile: true,
    markerRepoName,
    settingsOverrides: { automaticUpdateMode: 'notify' }
  })

  try {
    assert(
      hop1Session.runningVersion === startBuild.version,
      `Hop 1 start version mismatch: ${hop1Session.runningVersion}`
    )
    const check = await driveUpdaterCheck(hop1Session.page)
    assert(
      !check.timedOut &&
        check.status?.state === 'available' &&
        check.status?.version === frozen.frozenVersion,
      `Hop 1 expected available ${frozen.frozenVersion} via frozen ${legacy}, got ${JSON.stringify(check)}`
    )
    const dl = await driveUpdaterDownload(hop1Session.page)
    assert(
      !dl.timedOut && dl.status?.state === 'downloaded',
      `Hop 1 download failed: ${JSON.stringify(dl)}`
    )
    const hop1Logs = extractUpdaterLogs(hop1Session.logLines)
    assertSignatureVerificationRan(hop1Logs, 'onehop hop1')

    const oldMeta = readRuntimeMetadata(userDataDir)
    const oldPid = oldMeta?.pid ?? hop1Session.mainPid
    const oldRuntimeId = oldMeta?.runtimeId ?? null

    if (postHop1Scenario) {
      proxy.setScenario(postHop1Scenario)
    }

    await hop1Session.page.evaluate(() => window.api.updater.quitAndInstall())
    const exitDeadline = Date.now() + 90_000
    while (isPidAlive(oldPid) && Date.now() < exitDeadline) {
      await sleep(400)
    }
    await closeOrcaSession(hop1Session).catch(() => {})
    return { oldPid, oldRuntimeId, hop1Logs }
  } catch (error) {
    await closeOrcaSession(hop1Session).catch(() => {})
    throw error
  }
}

export async function stopRelaunchedRuntime(runtime) {
  killPidTree(runtime.pid)
  for (const proc of listOrcaProcesses()) {
    killPidTree(proc.ProcessId)
  }
  await sleep(1_000)
}

// ASCII-only prefix match: avoids PowerShell 5.1 codepage issues with the title's ellipsis.
const FINISHING_WINDOW_PS = `
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class OrcaE2EWin32 {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")]
  public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")]
  public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")]
  public static extern bool PostMessageW(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  public static List<string[]> List() {
    var rows = new List<string[]>();
    EnumWindows((h, l) => {
      var sb = new StringBuilder(512);
      GetWindowTextW(h, sb, 512);
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      rows.Add(new string[] { h.ToInt64().ToString(), pid.ToString(), IsWindowVisible(h) ? "1" : "0", sb.ToString() });
      return true;
    }, IntPtr.Zero);
    return rows;
  }
}
"@
$orca = @(Get-Process -Name Orca -ErrorAction SilentlyContinue)
$orcaPids = @($orca | ForEach-Object { [uint32]$_.Id })
$wins = @([OrcaE2EWin32]::List() | Where-Object { $orcaPids -contains [uint32]$_[1] -and $_[3] -ne '' })
$hit = $wins | Where-Object { $_[3] -eq 'Orca Setup' -or $_[3] -like 'Finishing update*' } | Select-Object -First 1
$closed = $false
if ($hit) {
  $closed = [OrcaE2EWin32]::PostMessageW([IntPtr][int64]$hit[0], 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
}
[pscustomobject]@{
  closed = [bool]$closed
  hwnd = if ($hit) { $hit[0] } else { $null }
  visible = if ($hit) { $hit[2] -eq '1' } else { $null }
  selfSession = (Get-Process -Id $PID).SessionId
  orcaProcs = @($orca | ForEach-Object { "$($_.Id):s$($_.SessionId)" })
  orcaWindows = @($wins | ForEach-Object { "pid=$($_[1]) visible=$($_[2]) titleLen=$($_[3].Length) title=$(($_[3] -replace '[^\\x20-\\x7E]', '?'))" })
} | ConvertTo-Json -Compress -Depth 4
`

export async function waitForAndCloseFinishingWindow({ timeoutMs = 90_000 } = {}) {
  const scriptPath = path.join(os.tmpdir(), `orca-e2e-finishing-window-${process.pid}.ps1`)
  writeFileSync(scriptPath, FINISHING_WINDOW_PS, 'ascii')
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      { encoding: 'utf8', timeout: 30_000, env: { ...process.env, PSModulePath: '' } }
    ).trim()
    last = JSON.parse(out)
    if (last.closed) {
      return last
    }
    await sleep(300)
  }
  throw new Error(
    `Timed out waiting for '${FINISHING_WINDOW_TITLE}' window after ${timeoutMs}ms; last probe: ${JSON.stringify(last)}`
  )
}
