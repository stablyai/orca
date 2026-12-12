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
  resolveCaseUserDataDir,
  writeLogExcerpt
} from './app-updater-driver.mjs'
import {
  assert,
  assertHopDownloadedExe,
  assertHopFetchedManifest,
  assertSignatureVerificationRan,
  extractUpdaterLogs,
  loadManifestText,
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

      const userDataDir = resolveCaseUserDataDir(caseDir)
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
        assertSignatureVerificationRan(preLogs, 'test-5a-delayed-update')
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
      const userDataDir = resolveCaseUserDataDir(caseDir)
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
        assertSignatureVerificationRan(preLogs, 'test-5b-rc-channel')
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

/** Independent renderer IPC picker test 5c: pinned downgrade to older bridge via stable.yml with genuinely divergent latest.yml decoy. */
export function runTest5cPickerBridgeDowngrade({ arch, builds, outDir, proxy }) {
  const { legacy, bridge, exe } = manifestNamesForArch(arch)
  return runCase({
    id: 'test-5c-picker-downgrade-bridge',
    title:
      'Version picker (renderer IPC): pinned downgrade to older bridge via stable.yml (divergent latest.yml decoy)',
    outDir,
    proxy,
    fn: async (caseDir) => {
      const startBuild = builds['bridge-new']
      const olderBridge = builds['bridge-old']
      const preBridgeReal = builds['real-stable']
      const divergentDecoy = loadManifestText(preBridgeReal, legacy)

      await cleanInstallBuild(startBuild)
      assertInstalledPublisherNames(startBuild.publisherName)
      clearUpdaterCache()

      proxy.setScenario({
        releases: [
          makeReleaseEntry(startBuild, arch, { includeBridge: true, includeLegacy: true }),
          makeReleaseEntry(olderBridge, arch, {
            includeBridge: true,
            includeLegacy: true,
            legacyManifestOverride: divergentDecoy
          }),
          makeReleaseEntry(preBridgeReal, arch, {
            tagOverride: preBridgeReal.tag,
            includeBridge: false,
            includeLegacy: true
          })
        ]
      })

      const userDataDir = resolveCaseUserDataDir(caseDir)
      const session = await launchOrcaForUpdater({
        userDataDir,
        proxyUrl: proxy.proxyUrl,
        logPath: path.join(caseDir, 'main.log'),
        seedProfile: true
      })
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

        const pinCheck = await driveUpdaterCheck(session.page, {
          channel: 'stable',
          targetTag: olderBridge.tag
        })
        assert(
          !pinCheck.timedOut &&
            pinCheck.status?.state === 'available' &&
            pinCheck.status?.version === olderBridge.version,
          `Pinned downgrade check failed: ${JSON.stringify(pinCheck)}`
        )
        const pinDl = await driveUpdaterDownload(session.page)
        assert(
          !pinDl.timedOut && pinDl.status?.state === 'downloaded',
          `Pinned downgrade download failed: ${JSON.stringify(pinDl)}`
        )
        const preLogs = extractUpdaterLogs(session.logLines)
        assertSignatureVerificationRan(preLogs, 'test-5c-picker-downgrade-bridge')
        const verified = await driveQuitAndInstallAndVerify({
          session,
          expectedVersion: olderBridge.version,
          expectedPublishers: olderBridge.publisherName,
          userDataDir,
          markerRepoName: session.markerRepoName
        })
        await verified.stopRelaunched()

        const reqs = proxy.getRequests()
        assertHopFetchedManifest(reqs, {
          tag: olderBridge.tag,
          manifestName: bridge,
          requireUpdaterNoCache: true
        })
        assertHopDownloadedExe(reqs, {
          tag: olderBridge.tag,
          exeName: exe,
          minBytes: olderBridge.size
        })
        const summary = summarizeProxyTraffic(reqs)
        assert(
          !summary.manifestGets.some((m) => m.pathname.endsWith(`/${legacy}`) && m.isUpdaterQuery),
          `Bridge picker downgrade must read ${bridge}, not ${legacy}: ${JSON.stringify(summary.manifestGets)}`
        )

        writeLogExcerpt(path.join(caseDir, 'updater-excerpt.log'), preLogs)
        return {
          fromVersion: startBuild.version,
          toVersion: olderBridge.version,
          listedTags: tags,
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

/** Independent renderer IPC picker test 5d: pinned downgrade to historical pre-bridge tag (HEAD stable.yml 404 -> latest.yml fallback). */
export function runTest5dPickerHistoricalPreBridge({ arch, builds, outDir, proxy }) {
  const { legacy, bridge, exe } = manifestNamesForArch(arch)
  return runCase({
    id: 'test-5d-picker-historical-pre-bridge',
    title:
      'Version picker (renderer IPC): historical pre-bridge pin (HEAD stable.yml 404 -> latest.yml fallback)',
    outDir,
    proxy,
    fn: async (caseDir) => {
      const startBuild = builds['bridge-old']
      const preBridgeReal = builds['real-stable']
      await cleanInstallBuild(startBuild)
      assertInstalledPublisherNames(startBuild.publisherName)
      clearUpdaterCache()

      proxy.setScenario({
        releases: [
          makeReleaseEntry(startBuild, arch, { includeBridge: true, includeLegacy: true }),
          makeReleaseEntry(preBridgeReal, arch, {
            tagOverride: preBridgeReal.tag,
            includeBridge: false,
            includeLegacy: true
          })
        ]
      })

      const userDataDir = resolveCaseUserDataDir(caseDir)
      const session = await launchOrcaForUpdater({
        userDataDir,
        proxyUrl: proxy.proxyUrl,
        logPath: path.join(caseDir, 'main.log'),
        seedProfile: true
      })
      try {
        const pinCheck = await driveUpdaterCheck(session.page, {
          channel: 'stable',
          targetTag: preBridgeReal.tag
        })
        assert(
          !pinCheck.timedOut &&
            pinCheck.status?.state === 'available' &&
            pinCheck.status?.version === preBridgeReal.version,
          `Historical pre-bridge renderer IPC picker check failed: ${JSON.stringify(pinCheck)}`
        )
        const pinDl = await driveUpdaterDownload(session.page)
        assert(
          !pinDl.timedOut && pinDl.status?.state === 'downloaded',
          `Historical pre-bridge picker download failed: ${JSON.stringify(pinDl)}`
        )
        const preLogs = extractUpdaterLogs(session.logLines)
        assertSignatureVerificationRan(preLogs, 'test-5d-picker-historical-pre-bridge')
        const verified = await driveQuitAndInstallAndVerify({
          session,
          expectedVersion: preBridgeReal.version,
          expectedPublishers: preBridgeReal.publisherName,
          userDataDir,
          markerRepoName: session.markerRepoName
        })
        await verified.stopRelaunched()

        const reqs = proxy.getRequests()
        const summary = summarizeProxyTraffic(reqs)
        assert(
          summary.manifestHeads.some((h) => h.pathname.endsWith(`/${bridge}`) && h.status === 404),
          `Expected HEAD ${bridge} 404 before historical ${legacy} fallback, saw ${JSON.stringify(summary.manifestHeads)}`
        )
        assertHopFetchedManifest(reqs, {
          tag: preBridgeReal.tag,
          manifestName: legacy,
          requireUpdaterNoCache: true
        })
        assertHopDownloadedExe(reqs, {
          tag: preBridgeReal.tag,
          exeName: exe,
          minBytes: preBridgeReal.size
        })

        writeLogExcerpt(path.join(caseDir, 'updater-excerpt.log'), preLogs)
        return {
          fromVersion: startBuild.version,
          toVersion: preBridgeReal.version,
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
