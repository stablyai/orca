// Part A Test 5 cases (x64): delayed update setting, RC channel, and version picker pin + historical pre-bridge 404 fallback.

import path from 'node:path'
import {
  assertInstalledPublisherNames,
  cleanInstallBuild,
  clearUpdaterCache,
  closeOrcaSession,
  driveQuitAndInstallAndVerify,
  driveUpdaterCheck,
  driveUpdaterDownload,
  launchOrcaForUpdater,
  readAppLogsFromUserData,
  writeLogExcerpt
} from './app-updater-driver.mjs'
import { driveRpcUpdaterCheck, driveRpcUpdaterDownload } from './runtime-rpc-client.mjs'
import {
  assert,
  assertHopDownloadedExe,
  assertHopFetchedManifest,
  extractUpdaterLogs,
  makeReleaseEntry,
  manifestNamesForArch,
  runCase,
  summarizeProxyTraffic
} from './scenario-runner.mjs'

export function runTest5aDelayed({ arch, builds, outDir, proxy, decoyLegacy }) {
  const { bridge, exe } = manifestNamesForArch(arch)
  return runCase({
    id: 'test-5a-delayed-update',
    title: 'Delayed update setting (held within delay, offered after aging out via stable.yml)',
    outDir,
    proxy,
    fn: async (caseDir) => {
      const fromBuild = builds['bridge-old']
      const toBuild = builds['bridge-new']
      await cleanInstallBuild(fromBuild)
      assertInstalledPublisherNames(fromBuild.publisherName)
      clearUpdaterCache()

      const oneDayAgo = new Date(Date.now() - 24 * 3600_000).toISOString()
      const tenDaysAgo = new Date(Date.now() - 10 * 24 * 3600_000).toISOString()
      const fortyDaysAgo = new Date(Date.now() - 40 * 24 * 3600_000).toISOString()

      proxy.setScenario({
        releases: [
          makeReleaseEntry(toBuild, arch, {
            publishedAt: oneDayAgo,
            legacyManifestOverride: decoyLegacy
          }),
          makeReleaseEntry(fromBuild, arch, { publishedAt: fortyDaysAgo })
        ]
      })

      const userDataDir = path.join(caseDir, 'user-data')
      const session = await launchOrcaForUpdater({
        userDataDir,
        proxyUrl: proxy.proxyUrl,
        logPath: path.join(caseDir, 'main.log'),
        seedProfile: true,
        settingsOverrides: { updateDelayDays: 7 }
      })
      try {
        const heldCheck = await driveUpdaterCheck(session.page)
        assert(
          !heldCheck.timedOut && heldCheck.status?.state === 'not-available',
          `Expected not-available while held by 7-day delay, got ${JSON.stringify(heldCheck)}`
        )
        assert(
          heldCheck.status?.delayedUpdate?.version === toBuild.version &&
            heldCheck.status?.delayedUpdate?.delayDays === 7,
          `Expected delayedUpdate for ${toBuild.version} (7d), got ${JSON.stringify(heldCheck.status)}`
        )

        proxy.setScenario({
          releases: [
            makeReleaseEntry(toBuild, arch, {
              publishedAt: tenDaysAgo,
              legacyManifestOverride: decoyLegacy
            }),
            makeReleaseEntry(fromBuild, arch, { publishedAt: fortyDaysAgo })
          ]
        })
        const agedCheck = await driveUpdaterCheck(session.page)
        assert(
          !agedCheck.timedOut &&
            agedCheck.status?.state === 'available' &&
            agedCheck.status?.version === toBuild.version,
          `Expected available after aging past 7d delay, got ${JSON.stringify(agedCheck)}`
        )
        const dlRes = await driveUpdaterDownload(session.page)
        assert(
          !dlRes.timedOut && dlRes.status?.state === 'downloaded',
          `Expected downloaded after delay cleared, got ${JSON.stringify(dlRes)}`
        )
        const preLogs = extractUpdaterLogs(session.logLines)
        const verified = await driveQuitAndInstallAndVerify({
          session,
          expectedVersion: toBuild.version,
          expectedPublishers: toBuild.publisherName,
          userDataDir,
          markerRepoName: session.markerRepoName
        })
        await verified.stopRelaunched()
        writeLogExcerpt(path.join(caseDir, 'updater-excerpt.log'), preLogs)
        const reqs = proxy.getRequests()
        assertHopFetchedManifest(reqs, {
          tag: toBuild.tag,
          manifestName: bridge,
          requireUpdaterNoCache: true
        })
        assertHopDownloadedExe(reqs, { tag: toBuild.tag, exeName: exe, minBytes: toBuild.size })
        return {
          fromVersion: fromBuild.version,
          toVersion: toBuild.version,
          heldDelayedUpdate: heldCheck.status.delayedUpdate,
          relaunchedPid: verified.relaunchedPid,
          relaunchedGraphStatus: verified.relaunchedGraphStatus,
          relaunchedAliveAfter4s: verified.relaunchedAliveAfter4s,
          toPublishers: verified.installedPublishers,
          runningVersionAfter: verified.runningVersion,
          updaterLogExcerpt: preLogs.slice(-25)
        }
      } catch (err) {
        writeLogExcerpt(
          path.join(caseDir, 'updater-excerpt.log'),
          extractUpdaterLogs(session.logLines)
        )
        await closeOrcaSession(session)
        throw err
      }
    }
  })
}

export function runTest5bRc({ arch, builds, outDir, proxy, decoyLegacy }) {
  const { bridge, exe } = manifestNamesForArch(arch)
  return runCase({
    id: 'test-5b-rc-channel',
    title: 'RC channel (stable ignores RC; includePrerelease installs RC via stable.yml)',
    outDir,
    proxy,
    fn: async (caseDir) => {
      const fromBuild = builds['bridge-old']
      const rcBuild = builds['bridge-rc']
      assert(Boolean(rcBuild), 'Missing bridge-rc build in catalog for x64 RC channel test')
      await cleanInstallBuild(fromBuild)
      assertInstalledPublisherNames(fromBuild.publisherName)
      clearUpdaterCache()
      proxy.setScenario({
        releases: [
          makeReleaseEntry(rcBuild, arch, {
            prerelease: true,
            includeLegacy: true,
            includeBridge: true,
            legacyManifestOverride: decoyLegacy
          }),
          makeReleaseEntry(fromBuild, arch, { prerelease: false })
        ]
      })
      const userDataDir = path.join(caseDir, 'user-data')
      const session = await launchOrcaForUpdater({
        userDataDir,
        proxyUrl: proxy.proxyUrl,
        logPath: path.join(caseDir, 'main.log'),
        seedProfile: true
      })
      try {
        const stableCheck = await driveUpdaterCheck(session.page)
        assert(
          !stableCheck.timedOut && stableCheck.status?.state === 'not-available',
          `Stable channel must ignore RC, got ${JSON.stringify(stableCheck)}`
        )
        const rcCheck = await driveUpdaterCheck(session.page, { includePrerelease: true })
        assert(
          !rcCheck.timedOut &&
            rcCheck.status?.state === 'available' &&
            rcCheck.status?.version === rcBuild.version,
          `RC check must discover ${rcBuild.version}, got ${JSON.stringify(rcCheck)}`
        )
        const dlRes = await driveUpdaterDownload(session.page)
        assert(
          !dlRes.timedOut && dlRes.status?.state === 'downloaded',
          `RC download failed: ${JSON.stringify(dlRes)}`
        )
        const preLogs = extractUpdaterLogs(session.logLines)
        const verified = await driveQuitAndInstallAndVerify({
          session,
          expectedVersion: rcBuild.version,
          expectedPublishers: rcBuild.publisherName,
          userDataDir,
          markerRepoName: session.markerRepoName
        })
        await verified.stopRelaunched()
        writeLogExcerpt(path.join(caseDir, 'updater-excerpt.log'), preLogs)
        const reqs = proxy.getRequests()
        assertHopFetchedManifest(reqs, {
          tag: rcBuild.tag,
          manifestName: bridge,
          requireUpdaterNoCache: true
        })
        assertHopDownloadedExe(reqs, { tag: rcBuild.tag, exeName: exe, minBytes: rcBuild.size })
        return {
          fromVersion: fromBuild.version,
          toVersion: rcBuild.version,
          relaunchedPid: verified.relaunchedPid,
          relaunchedGraphStatus: verified.relaunchedGraphStatus,
          relaunchedAliveAfter4s: verified.relaunchedAliveAfter4s,
          toPublishers: verified.installedPublishers,
          runningVersionAfter: verified.runningVersion,
          updaterLogExcerpt: preLogs.slice(-25)
        }
      } catch (err) {
        writeLogExcerpt(
          path.join(caseDir, 'updater-excerpt.log'),
          extractUpdaterLogs(session.logLines)
        )
        await closeOrcaSession(session)
        throw err
      }
    }
  })
}

export function runTest5cPickerPin({ arch, builds, outDir, proxy, decoyLegacy }) {
  const { legacy, bridge, exe } = manifestNamesForArch(arch)
  return runCase({
    id: 'test-5c-version-picker-pin',
    title:
      'Version picker + pinned downgrade (stable.yml) + historical pre-bridge pin (404 -> latest.yml on auto-relaunched process)',
    outDir,
    proxy,
    fn: async (caseDir) => {
      const startBuild = builds['bridge-new']
      const olderBridge = builds['bridge-old']
      const preBridgeReal = builds['real-stable']
      await cleanInstallBuild(startBuild)
      assertInstalledPublisherNames(startBuild.publisherName)
      clearUpdaterCache()

      proxy.setScenario({
        releases: [
          makeReleaseEntry(startBuild, arch, { includeBridge: true, includeLegacy: true }),
          makeReleaseEntry(olderBridge, arch, {
            includeBridge: true,
            includeLegacy: true,
            legacyManifestOverride: decoyLegacy
          }),
          makeReleaseEntry(preBridgeReal, arch, {
            tagOverride: preBridgeReal.tag,
            includeBridge: false,
            includeLegacy: true
          })
        ]
      })

      const userDataDir = path.join(caseDir, 'user-data')
      const session = await launchOrcaForUpdater({
        userDataDir,
        proxyUrl: proxy.proxyUrl,
        logPath: path.join(caseDir, 'main.log'),
        seedProfile: true
      })
      let hop1 = null
      try {
        const listed = await session.page.evaluate(() =>
          window.api.updater.listBuilds('stable', { force: true })
        )
        assert(listed?.ok === true, `listBuilds('stable') failed: ${JSON.stringify(listed)}`)
        const tags = listed.builds.map((b) => b.tag)
        assert(
          tags.includes(olderBridge.tag) && tags.includes(preBridgeReal.tag),
          `Picker missing expected tags (${olderBridge.tag}, ${preBridgeReal.tag}): ${JSON.stringify(tags)}`
        )

        const pinCheck1 = await driveUpdaterCheck(session.page, {
          channel: 'stable',
          targetTag: olderBridge.tag
        })
        assert(
          !pinCheck1.timedOut &&
            pinCheck1.status?.state === 'available' &&
            pinCheck1.status?.version === olderBridge.version,
          `Pinned downgrade check failed: ${JSON.stringify(pinCheck1)}`
        )
        const pinDl1 = await driveUpdaterDownload(session.page)
        assert(
          !pinDl1.timedOut && pinDl1.status?.state === 'downloaded',
          `Pinned downgrade download failed: ${JSON.stringify(pinDl1)}`
        )
        const logs1 = extractUpdaterLogs(session.logLines)
        const h1ReqEnd = proxy.getRequests().length
        hop1 = await driveQuitAndInstallAndVerify({
          session,
          expectedVersion: olderBridge.version,
          expectedPublishers: olderBridge.publisherName,
          userDataDir,
          markerRepoName: session.markerRepoName
        })

        // Hop 2 runs DIRECTLY on the automatically NSIS-relaunched process via named-pipe RPC.
        const pinCheck2 = await driveRpcUpdaterCheck(hop1.rpcRuntime.metadata, {
          targetTag: preBridgeReal.tag
        })
        assert(
          !pinCheck2.timedOut &&
            pinCheck2.status?.state === 'available' &&
            pinCheck2.status?.version === preBridgeReal.version,
          `Historical pre-bridge pin check failed on auto-relaunched process: ${JSON.stringify(pinCheck2)}`
        )
        const pinDl2 = await driveRpcUpdaterDownload(hop1.rpcRuntime.metadata)
        assert(
          !pinDl2.timedOut && pinDl2.status?.state === 'downloaded',
          `Historical pre-bridge pin download failed: ${JSON.stringify(pinDl2)}`
        )
        const hop2 = await driveQuitAndInstallAndVerify({
          rpcRuntime: hop1.rpcRuntime,
          expectedVersion: preBridgeReal.version,
          expectedPublishers: preBridgeReal.publisherName,
          userDataDir,
          markerRepoName: session.markerRepoName
        })
        hop1 = null
        await hop2.stopRelaunched()

        const h2Reqs = proxy.getRequests().slice(h1ReqEnd)
        const h2Summary = summarizeProxyTraffic(h2Reqs)
        assert(
          h2Summary.manifestHeads.some(
            (h) => h.pathname.endsWith(`/${bridge}`) && h.status === 404
          ),
          `Expected HEAD ${bridge} 404 before historical ${legacy} fallback, saw ${JSON.stringify(h2Summary.manifestHeads)}`
        )
        assertHopFetchedManifest(h2Reqs, {
          tag: preBridgeReal.tag,
          manifestName: legacy,
          requireUpdaterNoCache: true
        })
        assertHopDownloadedExe(h2Reqs, {
          tag: preBridgeReal.tag,
          exeName: exe,
          minBytes: preBridgeReal.size
        })

        const appLogs = extractUpdaterLogs(readAppLogsFromUserData(userDataDir))
        writeLogExcerpt(path.join(caseDir, 'updater-excerpt.log'), [
          '=== Hop 1 (pinned downgrade to bridge) ===',
          ...logs1,
          '=== Hop 2 (historical pre-bridge 404 fallback on auto-relaunched process) ===',
          ...appLogs
        ])
        return {
          fromVersion: startBuild.version,
          toVersion: `${olderBridge.version} -> ${preBridgeReal.version}`,
          listedTags: tags,
          relaunchedPid: hop2.relaunchedPid,
          relaunchedGraphStatus: hop2.relaunchedGraphStatus,
          relaunchedAliveAfter4s: hop2.relaunchedAliveAfter4s,
          toPublishers: hop2.installedPublishers,
          runningVersionAfter: hop2.runningVersion,
          updaterLogExcerpt: [...logs1.slice(-12), ...appLogs.slice(-15)]
        }
      } catch (err) {
        await (hop1 ? hop1.stopRelaunched() : closeOrcaSession(session))
        throw err
      }
    }
  })
}
