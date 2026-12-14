// Windows signing-bridge one-hop E2E cases (x64 and ARM64):
// 1. onehop-1-single-restart: old (<1.4.307) -> B -> X in a single restart (no second prompt, B never opens main app).
// 2. onehop-2-offline-fail-open: offline during finishing -> fails open to B main app.
// 3. onehop-3-bad-signature-fail-open: wrong-publisher X -> Authenticode rejects -> fails open to B main app.
// 4. onehop-4-window-close-blocked: WM_CLOSE on non-closable 'Orca Setup' window is ignored and download finishes to X.
// 5. onehop-5-timeout-fail-open: stalled download hits 30s no-progress timeout -> cancels & fails open to B main app.
// 6. onehop-6-loop-guard-after-failed-install: failed attempt persisted -> relaunching B with valid X opens B directly.
// 7. onehop-7-slow-steady-past-2min: steady slow download (>2 min) does not time out and finishes to X.

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  assertInstalledPublisherNames,
  getDefaultInstallPaths,
  isPidAlive,
  listOrcaProcesses,
  listPendingUpdaterFiles,
  readAppLogsFromUserData,
  readInstalledVersion,
  resolveCaseUserDataDir,
  sleep,
  writeLogExcerpt
} from './app-updater-driver.mjs'
import { signWithWrongPublisherCert } from './ephemeral-ca.mjs'
import {
  buildCustomManifest,
  ONEHOP_STATE_FILE,
  readInstalledOriginVersion,
  readOneHopStateFile,
  stopRelaunchedRuntime,
  triggerPreBridgeToBridgeUpgrade,
  waitForAndCloseFinishingWindow
} from './onehop-helpers.mjs'
import { waitForAutoRelaunchedRuntime } from './runtime-rpc-client.mjs'
import {
  assert,
  assertHopDownloadedExe,
  assertHopFetchedManifest,
  buildFrozenLegacyManifest,
  extractUpdaterLogs,
  loadManifestText,
  makeReleaseEntry,
  manifestNamesForArch,
  runCase
} from './scenario-runner.mjs'
import { isCanonicalCiUserDataDir } from './win-install-utils.mjs'

export async function runOneHopCases({
  arch,
  builds,
  outDir,
  proxy,
  freezeHelperPath = null,
  verifySourceDir = null,
  arm64BridgeManifestPath = null
}) {
  const startBuild = builds['real-stable']
  const bridgeBuild = builds['signpath-bridge'] ?? builds['bridge-new']
  const targetBuild = builds['azure-latest']
  assert(startBuild, `Missing 'real-stable' build in ${arch} catalog for one-hop suite`)
  assert(bridgeBuild, `Missing bridge build ('signpath-bridge' or 'bridge-new') in ${arch} catalog`)
  assert(targetBuild, `Missing 'azure-latest' build in ${arch} catalog for one-hop suite`)

  const useRealHop1 = Boolean(builds['signpath-bridge'] && freezeHelperPath && verifySourceDir)
  let frozen = null
  if (useRealHop1) {
    const arm64ManifestText = arm64BridgeManifestPath
      ? readFileSync(arm64BridgeManifestPath, 'utf8')
      : loadManifestText(bridgeBuild, 'latest-arm64.yml')
    frozen = buildFrozenLegacyManifest({
      bridgeBuild,
      arm64ManifestText,
      arch,
      tempDir: outDir,
      freezeHelperPath,
      verifySourceDir
    })
  }

  const { bridge, exe } = manifestNamesForArch(arch)
  const { installDir, exePath } = getDefaultInstallPaths()
  const standardPostHop1Scenario = {
    releases: [
      makeReleaseEntry(targetBuild, arch, {
        includeBridge: true,
        includeLegacy: true,
        ...(frozen ? { legacyManifestOverride: frozen.frozenYaml } : {}),
        publishedAt: new Date(Date.now() - 5 * 24 * 3600_000).toISOString()
      }),
      makeReleaseEntry(bridgeBuild, arch, {
        ...(frozen ? { tagOverride: frozen.frozenBridgeTag } : {}),
        includeBridge: true,
        includeLegacy: true,
        publishedAt: new Date(Date.now() - 10 * 24 * 3600_000).toISOString()
      })
    ]
  }

  const results = []

  results.push(
    await runCase({
      id: 'onehop-1-single-restart',
      title: `One-hop single restart (${startBuild.version} -> ${bridgeBuild.version} -> ${targetBuild.version})`,
      outDir,
      proxy,
      fn: async (caseDir) => {
        const userDataDir = resolveCaseUserDataDir(caseDir)
        const markerRepoName = `e2e-marker-onehop-1-${arch}`
        const { oldPid, oldRuntimeId, hop1Logs } = await triggerPreBridgeToBridgeUpgrade({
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
          postHop1Scenario: standardPostHop1Scenario
        })

        const runtime = await waitForAutoRelaunchedRuntime({
          userDataDir,
          oldPid,
          oldRuntimeId,
          expectedVersion: targetBuild.version,
          expectedExePath: exePath,
          expectedMarkerRepoName: markerRepoName,
          listOrcaProcesses,
          isPidAlive,
          timeoutMs: 240_000
        })
        await stopRelaunchedRuntime(runtime)

        const reqs = proxy.getRequests()
        assertHopFetchedManifest(reqs, {
          tag: targetBuild.tag,
          manifestName: bridge,
          requireUpdaterNoCache: true
        })
        assertHopDownloadedExe(reqs, { tag: targetBuild.tag, exeName: exe, minBytes: 1 })
        assert(
          readInstalledVersion(installDir) === targetBuild.version,
          `Expected disk version ${targetBuild.version}, got ${readInstalledVersion(installDir)}`
        )
        assertInstalledPublisherNames(targetBuild.publisherName)

        const state = readOneHopStateFile(userDataDir)
        assert(
          state?.bridgeVersion === bridgeBuild.version && state?.attempts === 1,
          `Unexpected one-hop state after single-restart success: ${JSON.stringify(state)}`
        )
        const appLogs = extractUpdaterLogs(readAppLogsFromUserData(userDataDir))
        writeLogExcerpt(path.join(caseDir, 'updater-excerpt.log'), [...hop1Logs, ...appLogs])
        return {
          mode: useRealHop1 ? 'real-signpath-hop1' : 'nsis-updated-handoff',
          landedVersion: runtime.status.appVersion,
          oneHopState: state,
          finalOrigin: readInstalledOriginVersion(installDir)
        }
      }
    })
  )

  results.push(
    await runCase({
      id: 'onehop-2-offline-fail-open',
      title: 'One-hop offline during finishing fails open to bridge main app',
      outDir,
      proxy,
      fn: async (caseDir) => {
        const userDataDir = resolveCaseUserDataDir(caseDir)
        const markerRepoName = `e2e-marker-onehop-2-${arch}`
        const { oldPid, oldRuntimeId } = await triggerPreBridgeToBridgeUpgrade({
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
          postHop1Scenario: { offline: true, releases: [] }
        })

        const runtime = await waitForAutoRelaunchedRuntime({
          userDataDir,
          oldPid,
          oldRuntimeId,
          expectedVersion: bridgeBuild.version,
          expectedExePath: exePath,
          expectedMarkerRepoName: markerRepoName,
          listOrcaProcesses,
          isPidAlive,
          timeoutMs: 180_000
        })
        await stopRelaunchedRuntime(runtime)

        const state = readOneHopStateFile(userDataDir)
        assert(
          state?.bridgeVersion === bridgeBuild.version && state?.attempts === 1,
          `Expected loop-guard state after offline fail-open, got ${JSON.stringify(state)}`
        )
        assert(
          readInstalledOriginVersion(installDir) === startBuild.version,
          'Origin file mismatch'
        )
        return { landedVersion: runtime.status.appVersion, oneHopState: state }
      }
    })
  )

  results.push(
    await runCase({
      id: 'onehop-3-bad-signature-fail-open',
      title: 'One-hop bad signature on target release fails open to bridge main app',
      outDir,
      proxy,
      fn: async (caseDir) => {
        const controlDir = path.join(caseDir, 'wrong-publisher-control')
        mkdirSync(controlDir, { recursive: true })
        const tamperedExe = path.join(controlDir, exe)
        signWithWrongPublisherCert({
          srcExe: targetBuild.installerPath,
          destExe: tamperedExe,
          certs: proxy.certs
        })
        const tamperedSha512 = createHash('sha512')
          .update(readFileSync(tamperedExe))
          .digest('base64')
        const tamperedSize = statSync(tamperedExe).size
        const tamperedManifest = buildCustomManifest(loadManifestText(targetBuild, bridge), {
          version: targetBuild.version,
          exeName: exe,
          sha512: tamperedSha512,
          size: tamperedSize
        })

        const userDataDir = resolveCaseUserDataDir(caseDir)
        const markerRepoName = `e2e-marker-onehop-3-${arch}`
        const { oldPid, oldRuntimeId } = await triggerPreBridgeToBridgeUpgrade({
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
          postHop1Scenario: {
            releases: [
              makeReleaseEntry(targetBuild, arch, {
                includeBridge: true,
                includeLegacy: true,
                includeBlockmap: false,
                bridgeManifestOverride: tamperedManifest,
                exeFilePathOverride: tamperedExe,
                publishedAt: new Date(Date.now() - 5 * 24 * 3600_000).toISOString()
              }),
              makeReleaseEntry(bridgeBuild, arch, {
                includeBridge: true,
                includeLegacy: true,
                publishedAt: new Date(Date.now() - 10 * 24 * 3600_000).toISOString()
              })
            ]
          }
        })

        const runtime = await waitForAutoRelaunchedRuntime({
          userDataDir,
          oldPid,
          oldRuntimeId,
          expectedVersion: bridgeBuild.version,
          expectedExePath: exePath,
          expectedMarkerRepoName: markerRepoName,
          listOrcaProcesses,
          isPidAlive,
          timeoutMs: 180_000
        })
        await stopRelaunchedRuntime(runtime)

        const state = readOneHopStateFile(userDataDir)
        assert(
          state?.bridgeVersion === bridgeBuild.version && state?.attempts === 1,
          `Expected loop-guard state after bad signature, got ${JSON.stringify(state)}`
        )
        const stagedExes = listPendingUpdaterFiles().filter((f) => f.toLowerCase().endsWith('.exe'))
        assert(
          stagedExes.length === 0,
          `Bad-sig installer left in pending/: ${stagedExes.join(',')}`
        )
        assert(
          readInstalledVersion(installDir) === bridgeBuild.version,
          'Disk version changed on bad sig'
        )
        return { landedVersion: runtime.status.appVersion, oneHopState: state }
      }
    })
  )

  results.push(
    await runCase({
      id: 'onehop-4-window-close-blocked',
      title: 'One-hop non-closable Orca Setup window ignores WM_CLOSE and completes to target',
      outDir,
      proxy,
      fn: async (caseDir) => {
        const userDataDir = resolveCaseUserDataDir(caseDir)
        const markerRepoName = `e2e-marker-onehop-4-${arch}`
        const { oldPid, oldRuntimeId } = await triggerPreBridgeToBridgeUpgrade({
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
          postHop1Scenario: {
            ...standardPostHop1Scenario,
            throttleExeSeconds: 20
          }
        })

        const closeAttempt = await waitForAndCloseFinishingWindow({ timeoutMs: 120_000 })
        const runtime = await waitForAutoRelaunchedRuntime({
          userDataDir,
          oldPid,
          oldRuntimeId,
          expectedVersion: targetBuild.version,
          expectedExePath: exePath,
          expectedMarkerRepoName: markerRepoName,
          listOrcaProcesses,
          isPidAlive,
          timeoutMs: 240_000
        })
        await stopRelaunchedRuntime(runtime)

        const state = readOneHopStateFile(userDataDir)
        assert(
          state?.bridgeVersion === bridgeBuild.version && state?.attempts === 1,
          `Expected loop-guard state after blocked close, got ${JSON.stringify(state)}`
        )
        return { closeAttempt, landedVersion: runtime.status.appVersion, oneHopState: state }
      }
    })
  )

  results.push(
    await runCase({
      id: 'onehop-5-timeout-fail-open',
      title: 'One-hop stalled download times out after ~30s stall and fails open to bridge app',
      outDir,
      proxy,
      fn: async (caseDir) => {
        const userDataDir = resolveCaseUserDataDir(caseDir)
        const markerRepoName = `e2e-marker-onehop-5-${arch}`
        const startedAt = Date.now()
        const { oldPid, oldRuntimeId } = await triggerPreBridgeToBridgeUpgrade({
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
          postHop1Scenario: {
            ...standardPostHop1Scenario,
            stallExeDownloads: true,
            stallAfterBytes: 65_536
          }
        })

        const runtime = await waitForAutoRelaunchedRuntime({
          userDataDir,
          oldPid,
          oldRuntimeId,
          expectedVersion: bridgeBuild.version,
          expectedExePath: exePath,
          expectedMarkerRepoName: markerRepoName,
          listOrcaProcesses,
          isPidAlive,
          timeoutMs: 240_000
        })
        const elapsedMs = Date.now() - startedAt
        await stopRelaunchedRuntime(runtime)

        const state = readOneHopStateFile(userDataDir)
        assert(
          state?.bridgeVersion === bridgeBuild.version && state?.attempts === 1,
          `Expected loop-guard state after download timeout, got ${JSON.stringify(state)}`
        )
        // Whole-case time includes two installs, so time the stall itself: stalled response to the bridge app's next request.
        const reqs = proxy.getRequests()
        const stallIndex = reqs.findIndex((r) => r.stalled)
        const afterStall = stallIndex !== -1 ? reqs[stallIndex + 1] : null
        const stallMs = afterStall
          ? Date.parse(afterStall.ts) - Date.parse(reqs[stallIndex].ts)
          : null
        assert(
          stallMs !== null && stallMs >= 25_000 && stallMs < 60_000,
          `Expected fail-open ~30s after the stall (25s..60s), got ${stallMs}ms (case ${elapsedMs}ms)`
        )
        return { stallMs, elapsedMs, landedVersion: runtime.status.appVersion, oneHopState: state }
      }
    })
  )

  results.push(
    await runCase({
      id: 'onehop-6-loop-guard-after-failed-install',
      title: 'One-hop loop guard prevents retriggering on next launch after a failed attempt',
      outDir,
      proxy,
      fn: async (caseDir) => {
        const userDataDir = resolveCaseUserDataDir(caseDir)
        const markerRepoName = `e2e-marker-onehop-6-${arch}`
        const { oldPid, oldRuntimeId } = await triggerPreBridgeToBridgeUpgrade({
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
          postHop1Scenario: { offline: true, releases: [] }
        })

        const firstRuntime = await waitForAutoRelaunchedRuntime({
          userDataDir,
          oldPid,
          oldRuntimeId,
          expectedVersion: bridgeBuild.version,
          expectedExePath: exePath,
          expectedMarkerRepoName: markerRepoName,
          listOrcaProcesses,
          isPidAlive,
          timeoutMs: 180_000
        })
        const firstPid = firstRuntime.pid
        const firstRuntimeId = firstRuntime.runtimeId
        await stopRelaunchedRuntime(firstRuntime)

        const statePath = path.join(userDataDir, ONEHOP_STATE_FILE)
        writeFileSync(
          statePath,
          `${JSON.stringify({ bridgeVersion: bridgeBuild.version, attempts: 1 }, null, 2)}\n`,
          'utf8'
        )

        await sleep(1_000)
        proxy.setScenario(standardPostHop1Scenario)
        proxy.resetRequests()
        const relaunchEnv = { ...process.env }
        if (!isCanonicalCiUserDataDir(userDataDir)) {
          relaunchEnv.ORCA_E2E_USER_DATA_DIR = userDataDir
        }
        const relaunched = spawn(exePath, ['--updated'], {
          stdio: 'ignore',
          detached: true,
          windowsHide: false,
          env: relaunchEnv
        })
        relaunched.unref()

        const secondRuntime = await waitForAutoRelaunchedRuntime({
          userDataDir,
          oldPid: firstPid,
          oldRuntimeId: firstRuntimeId,
          expectedVersion: bridgeBuild.version,
          expectedExePath: exePath,
          expectedMarkerRepoName: markerRepoName,
          listOrcaProcesses,
          isPidAlive,
          timeoutMs: 120_000
        })
        await stopRelaunchedRuntime(secondRuntime)

        const finalState = readOneHopStateFile(userDataDir)
        assert(
          finalState?.bridgeVersion === bridgeBuild.version && finalState?.attempts === 1,
          `Loop guard should not have re-attempted one-hop: ${JSON.stringify(finalState)}`
        )
        const guardedExeDownloads = proxy
          .getRequests()
          .filter((r) => r.method === 'GET' && String(r.pathname).endsWith(`/${exe}`))
        assert(
          guardedExeDownloads.length === 0,
          `Loop-guarded launch must not download the target installer: ${JSON.stringify(guardedExeDownloads)}`
        )
        assert(
          readInstalledVersion(installDir) === bridgeBuild.version,
          `Loop guard must keep bridge version ${bridgeBuild.version}, got ${readInstalledVersion(installDir)}`
        )
        return { landedVersion: secondRuntime.status.appVersion, oneHopState: finalState }
      }
    })
  )

  results.push(
    await runCase({
      id: 'onehop-7-slow-steady-past-2min',
      title: 'One-hop slow steady download past 2 min completes without timing out',
      outDir,
      proxy,
      fn: async (caseDir) => {
        const userDataDir = resolveCaseUserDataDir(caseDir)
        const markerRepoName = `e2e-marker-onehop-7-${arch}`
        const startedAt = Date.now()
        const { oldPid, oldRuntimeId } = await triggerPreBridgeToBridgeUpgrade({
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
          postHop1Scenario: {
            ...standardPostHop1Scenario,
            throttleExeSeconds: 130
          }
        })

        const runtime = await waitForAutoRelaunchedRuntime({
          userDataDir,
          oldPid,
          oldRuntimeId,
          expectedVersion: targetBuild.version,
          expectedExePath: exePath,
          expectedMarkerRepoName: markerRepoName,
          listOrcaProcesses,
          isPidAlive,
          timeoutMs: 360_000
        })
        const elapsedMs = Date.now() - startedAt
        await stopRelaunchedRuntime(runtime)

        assert(
          readInstalledVersion(installDir) === targetBuild.version,
          `Expected disk version ${targetBuild.version}, got ${readInstalledVersion(installDir)}`
        )
        assert(
          elapsedMs >= 120_000,
          `Slow steady download finished unexpectedly fast (${elapsedMs}ms)`
        )
        const state = readOneHopStateFile(userDataDir)
        assert(
          state?.bridgeVersion === bridgeBuild.version && state?.attempts === 1,
          `Unexpected one-hop state after slow steady success: ${JSON.stringify(state)}`
        )
        return { elapsedMs, landedVersion: runtime.status.appVersion, oneHopState: state }
      }
    })
  )

  return results
}
