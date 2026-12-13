// Screenshot-only walk through the one-restart update (x64): the old app's update prompt,
// the "Finishing update" window mid-download, and the newest app after it opens.
// Hop 1's download is simulated exactly like the onehop suite (the test bridge is not SignPath-signed).

import { spawn } from 'node:child_process'
import { readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  assertInstalledPublisherNames,
  cleanInstallBuild,
  clearUpdaterCache,
  closeOrcaSession,
  driveUpdaterCheck,
  getDefaultInstallPaths,
  isPidAlive,
  launchOrcaForUpdater,
  listOrcaProcesses,
  readInstalledVersion,
  resolveCaseUserDataDir,
  sleep
} from './app-updater-driver.mjs'
import {
  readOneHopStateFile,
  stopRelaunchedRuntime,
  triggerPreBridgeToBridgeUpgrade
} from './onehop-helpers.mjs'
import { waitForAutoRelaunchedRuntime } from './runtime-rpc-client.mjs'
import { assert, makeReleaseEntry, runCase } from './scenario-runner.mjs'

function startScreenRecorder(caseDir) {
  const stopFile = path.join(caseDir, 'recorder.stop')
  let output = ''
  const child = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      path.join(import.meta.dirname, 'screen-recorder.ps1'),
      '-OutDir',
      caseDir,
      '-StopFile',
      stopFile
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PSModulePath: '' } }
  )
  child.stdout.on('data', (chunk) => (output += chunk))
  child.stderr.on('data', (chunk) => (output += chunk))
  const exited = new Promise((resolve) => child.once('exit', resolve))
  return {
    async stop() {
      writeFileSync(stopFile, 'stop', 'utf8')
      await Promise.race([exited, sleep(30_000)])
      return output.trim().slice(-600)
    }
  }
}

export async function runOneHopScreenshotCase({ arch, builds, outDir, proxy }) {
  const startBuild = builds['real-stable']
  const bridgeBuild = builds['bridge-new']
  const targetBuild = builds['azure-latest']
  assert(startBuild && bridgeBuild && targetBuild, 'Missing builds for one-hop screenshots')
  const { installDir, exePath } = getDefaultInstallPaths()
  const daysAgo = (days) => new Date(Date.now() - days * 24 * 3600_000).toISOString()

  return [
    await runCase({
      id: 'onehop-screenshots',
      title: `One-restart update screenshots (${startBuild.version} -> ${bridgeBuild.version} -> ${targetBuild.version})`,
      outDir,
      proxy,
      fn: async (caseDir) => {
        const userDataDir = resolveCaseUserDataDir(caseDir)

        // 1. Real old release is offered the bridge through latest.yml: capture its update prompt.
        await cleanInstallBuild(startBuild)
        assertInstalledPublisherNames(startBuild.publisherName)
        clearUpdaterCache()
        proxy.setScenario({
          releases: [makeReleaseEntry(bridgeBuild, arch, { publishedAt: daysAgo(10) })]
        })
        const session = await launchOrcaForUpdater({
          userDataDir,
          proxyUrl: proxy.proxyUrl,
          logPath: path.join(caseDir, 'old-app-main.log'),
          seedProfile: true,
          settingsOverrides: { automaticUpdateMode: 'notify' }
        })
        let offered
        try {
          assert(
            session.runningVersion === startBuild.version,
            `Old app version mismatch: ${session.runningVersion}`
          )
          const check = await driveUpdaterCheck(session.page)
          assert(
            check.status?.state === 'available',
            `Old app was not offered the bridge: ${JSON.stringify(check)}`
          )
          offered = check.status.version
          await sleep(2_500)
          await session.page
            .screenshot({
              path: path.join(caseDir, '01-old-app-update-prompt.png'),
              timeout: 30_000
            })
            .catch((err) => console.log(`[screenshots] old app page screenshot failed: ${err}`))
        } finally {
          await closeOrcaSession(session, { forceKill: true })
        }

        // 2. Bridge installs as an update over the old release, then finishes by itself.
        const recorder = startScreenRecorder(caseDir)
        await sleep(4_000)
        const { oldPid, oldRuntimeId } = await triggerPreBridgeToBridgeUpgrade({
          startBuild,
          bridgeBuild,
          targetBuild,
          arch,
          proxy,
          caseDir,
          userDataDir,
          markerRepoName: `e2e-marker-onehop-shots-${arch}`,
          useRealHop1: false,
          frozen: null,
          silentHop1: false,
          postHop1Scenario: {
            throttleExeSeconds: 18,
            releases: [
              makeReleaseEntry(targetBuild, arch, { publishedAt: daysAgo(5) }),
              makeReleaseEntry(bridgeBuild, arch, { publishedAt: daysAgo(10) })
            ]
          }
        })
        let recorderOutput
        let runtime
        try {
          runtime = await waitForAutoRelaunchedRuntime({
            userDataDir,
            oldPid,
            oldRuntimeId,
            expectedVersion: targetBuild.version,
            expectedExePath: exePath,
            expectedMarkerRepoName: `e2e-marker-onehop-shots-${arch}`,
            listOrcaProcesses,
            isPidAlive,
            timeoutMs: 300_000
          })
          // 3. Let the newest app paint before the last frames.
          await sleep(8_000)
        } finally {
          recorderOutput = await recorder.stop()
        }
        await stopRelaunchedRuntime(runtime)

        const images = readdirSync(caseDir).filter((f) => f.endsWith('.png'))
        const state = readOneHopStateFile(userDataDir)
        assert(
          readInstalledVersion(installDir) === targetBuild.version,
          `Expected disk version ${targetBuild.version}, got ${readInstalledVersion(installDir)}`
        )
        assert(
          images.some((f) => f.includes('finishing')),
          `No frame captured the Finishing update window; recorder: ${recorderOutput}`
        )
        return {
          offeredToOldApp: offered,
          landedVersion: runtime.status.appVersion,
          oneHopState: state,
          recorderOutput,
          imageCount: images.length,
          finishingFrames: images.filter((f) => f.includes('finishing')).length
        }
      }
    })
  ]
}
