// Shared helpers for the Windows signing-bridge one-hop E2E cases.

import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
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
import { isCanonicalCiUserDataDir, removeDirWithRetrySync } from './win-install-utils.mjs'

export const FINISHING_WINDOW_TITLE = 'Finishing update…'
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
  postHop1Scenario
}) {
  const { legacy } = manifestNamesForArch(arch)
  await cleanInstallBuild(startBuild)
  assertInstalledPublisherNames(startBuild.publisherName)
  clearUpdaterCache()

  if (!useRealHop1) {
    seedProxyProfile(userDataDir, proxy.proxyUrl, markerRepoName)
    proxy.setScenario(postHop1Scenario)
    const child = spawn(bridgeBuild.installerPath, ['--updated', '/S', '--force-run'], {
      stdio: 'ignore',
      detached: true,
      windowsHide: true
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

export async function waitForAndCloseFinishingWindow({ timeoutMs = 90_000 } = {}) {
  const psScript = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class OrcaE2EWin32 {
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern IntPtr FindWindowW(string lpClassName, string lpWindowName);
  [DllImport("user32.dll")]
  public static extern bool PostMessageW(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
}
"@
$hwnd = [OrcaE2EWin32]::FindWindowW($null, ${JSON.stringify(FINISHING_WINDOW_TITLE)})
if ($hwnd -ne [IntPtr]::Zero) {
  [void][OrcaE2EWin32]::PostMessageW($hwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
  Write-Output "CLOSED:$($hwnd.ToInt64())"
} else {
  Write-Output "NOT_FOUND"
}
`
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      {
        encoding: 'utf8',
        timeout: 10_000,
        env: { ...process.env, PSModulePath: '' }
      }
    ).trim()
    if (out.startsWith('CLOSED:')) {
      return out
    }
    await sleep(300)
  }
  throw new Error(`Timed out waiting for '${FINISHING_WINDOW_TITLE}' window after ${timeoutMs}ms`)
}
