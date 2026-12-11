// Part A E2E cases (free — Azure-signed e2etest bridge builds + real SignPath-signed stable from GitHub).

import path from 'node:path'
import {
  cleanInstallBuild,
  clearUpdaterCache,
  closeOrcaSession,
  driveQuitAndInstallAndVerify,
  driveUpdaterCheck,
  driveUpdaterDownload,
  getDefaultInstallPaths,
  launchOrcaForUpdater,
  readInstalledVersion,
  writeLogExcerpt
} from './app-updater-driver.mjs'
import {
  assert,
  extractUpdaterLogs,
  makeReleaseEntry,
  manifestNamesForArch,
  runCase,
  runStandardUpdateFlow,
  summarizeProxyTraffic
} from './scenario-runner.mjs'

export async function runPartACases({ arch, builds, outDir, proxy }) {
  const { legacy, bridge } = manifestNamesForArch(arch)
  const results = []

  // Test 1: Bridge -> newer bridge via stable*.yml
  results.push(
    await runCase({
      id: 'test-1-bridge-to-bridge',
      title: `Bridge -> newer bridge via ${bridge}`,
      outDir,
      proxy,
      fn: async (caseDir) => {
        const res = await runStandardUpdateFlow({
          proxy,
          fromBuild: builds['bridge-old'],
          toBuild: builds['bridge-new'],
          caseDir,
          cacheMode: 'cold',
          feedReleases: [
            makeReleaseEntry(builds['bridge-new'], arch, {
              includeLegacy: false,
              includeBridge: true
            }),
            makeReleaseEntry(builds['bridge-old'], arch)
          ]
        })
        const summary = summarizeProxyTraffic(proxy.getRequests())
        assert(
          summary.manifestGets.some((m) => m.includes(bridge)),
          `Expected GET ${bridge}, saw ${JSON.stringify(summary.manifestGets)}`
        )
        assert(
          !summary.manifestGets.some((m) => m.includes(legacy)),
          `Bridge must not read ${legacy}, saw ${JSON.stringify(summary.manifestGets)}`
        )
        return res
      }
    })
  )

  // Test 2: Bridge -> Azure-signed build via stable*.yml
  results.push(
    await runCase({
      id: 'test-2-bridge-to-azure',
      title: `Bridge -> Azure-signed build via ${bridge}`,
      outDir,
      proxy,
      fn: async (caseDir) => {
        const res = await runStandardUpdateFlow({
          proxy,
          fromBuild: builds['bridge-new'],
          toBuild: builds['azure-latest'],
          caseDir,
          cacheMode: 'cold',
          feedReleases: [
            makeReleaseEntry(builds['azure-latest'], arch, {
              includeLegacy: false,
              includeBridge: true
            }),
            makeReleaseEntry(builds['bridge-new'], arch)
          ]
        })
        const summary = summarizeProxyTraffic(proxy.getRequests())
        assert(
          summary.manifestGets.some((m) => m.includes(bridge)),
          `Expected GET ${bridge}, saw ${JSON.stringify(summary.manifestGets)}`
        )
        return res
      }
    })
  )

  // Test 3: Negative control — current real SignPath stable -> Azure-signed build served as latest*.yml: MUST REFUSE
  results.push(
    await runCase({
      id: 'test-3-real-stable-rejects-azure',
      title: `Negative control: real stable -> Azure-signed build via ${legacy} MUST REFUSE`,
      outDir,
      proxy,
      fn: async (caseDir) => {
        const realStable = builds['real-stable']
        const azureBuild = builds['azure-latest']
        await cleanInstallBuild(realStable)
        clearUpdaterCache()
        proxy.setScenario({
          releases: [
            makeReleaseEntry(azureBuild, arch, { includeLegacy: true, includeBridge: true }),
            makeReleaseEntry(realStable, arch, { includeLegacy: true, includeBridge: false })
          ]
        })
        const session = await launchOrcaForUpdater({
          userDataDir: path.join(caseDir, 'user-data'),
          proxyUrl: proxy.proxyUrl,
          logPath: path.join(caseDir, 'main.log'),
          seedProfile: true
        })
        try {
          assert(
            session.runningVersion === realStable.version,
            `Expected real stable ${realStable.version}, got ${session.runningVersion}`
          )
          const checkRes = await driveUpdaterCheck(session.page)
          assert(
            !checkRes.timedOut && checkRes.status?.state === 'available',
            `Expected real stable to discover ${azureBuild.version}, got ${JSON.stringify(checkRes)}`
          )
          const dlRes = await driveUpdaterDownload(session.page)
          await session.page
            .screenshot({
              path: path.join(caseDir, 'publisher-mismatch-refused.png'),
              fullPage: false
            })
            .catch(() => {})
          const logs = extractUpdaterLogs(session.logLines)
          writeLogExcerpt(path.join(caseDir, 'updater-excerpt.log'), logs)

          assert(
            !dlRes.timedOut && dlRes.status?.state === 'error',
            `Expected publisher mismatch error, got ${JSON.stringify(dlRes)}`
          )
          const combined = `${dlRes.status?.message ?? ''}\n${logs.join('\n')}`
          assert(
            /not signed by the application owner|Sign verification failed|ERR_UPDATER_INVALID_SIGNATURE|SignPath Foundation/i.test(
              combined
            ),
            `Error did not show signature verification refusal: ${combined}`
          )
          const diskVer = readInstalledVersion(getDefaultInstallPaths().installDir)
          assert(
            diskVer === realStable.version,
            `Installed version must remain ${realStable.version}, got ${diskVer}`
          )
          const summary = summarizeProxyTraffic(proxy.getRequests())
          assert(
            summary.manifestGets.some((m) => m.includes(legacy)),
            `Real stable should have read ${legacy}, saw ${JSON.stringify(summary.manifestGets)}`
          )
          return {
            fromVersion: realStable.version,
            toVersion: azureBuild.version,
            fromSigner: realStable.signature.Subject,
            toSigner: azureBuild.signature.Subject,
            refusedMessage: dlRes.status.message,
            runningVersionAfter: diskVer,
            updaterLogExcerpt: logs.slice(-25)
          }
        } finally {
          await closeOrcaSession(session)
        }
      }
    })
  )

  // Test 4a: Differential blockmap download (warm cache)
  results.push(
    await runCase({
      id: 'test-4a-differential-warm-cache',
      title: 'Differential blockmap download (warm cache)',
      outDir,
      proxy,
      fn: async (caseDir) => {
        const res = await runStandardUpdateFlow({
          proxy,
          fromBuild: builds['bridge-old'],
          toBuild: builds['bridge-new'],
          caseDir,
          cacheMode: 'warm',
          feedReleases: [
            makeReleaseEntry(builds['bridge-new'], arch, { includeBlockmap: true }),
            makeReleaseEntry(builds['bridge-old'], arch, { includeBlockmap: true })
          ]
        })
        const summary = summarizeProxyTraffic(proxy.getRequests())
        assert(
          summary.blockmapGets.length >= 1,
          `Expected .blockmap fetch, saw ${JSON.stringify(summary.blockmapGets)}`
        )
        assert(
          summary.rangeRequestCount >= 1 && summary.fullRequestCount === 0,
          `Expected differential 206 Range requests without full 200 GET, saw ranges=${summary.rangeRequestCount}, full=${summary.fullRequestCount}`
        )
        assert(
          summary.totalExeBytes < builds['bridge-new'].size,
          `Expected differential bytes (${summary.totalExeBytes}) < full installer size (${builds['bridge-new'].size})`
        )
        return res
      }
    })
  )

  // Test 4b: Full download fallback (cold cache)
  results.push(
    await runCase({
      id: 'test-4b-full-cold-cache',
      title: 'Full download fallback (cold cache)',
      outDir,
      proxy,
      fn: async (caseDir) => {
        const res = await runStandardUpdateFlow({
          proxy,
          fromBuild: builds['bridge-old'],
          toBuild: builds['bridge-new'],
          caseDir,
          cacheMode: 'cold',
          feedReleases: [
            makeReleaseEntry(builds['bridge-new'], arch, { includeBlockmap: true }),
            makeReleaseEntry(builds['bridge-old'], arch, { includeBlockmap: true })
          ]
        })
        const summary = summarizeProxyTraffic(proxy.getRequests())
        assert(
          summary.fullRequestCount >= 1 && summary.totalExeBytes >= builds['bridge-new'].size,
          `Expected full 200 download >= ${builds['bridge-new'].size} bytes, saw ${JSON.stringify(summary)}`
        )
        return res
      }
    })
  )

  // Test 4c: Full download fallback (warm cache + 404 .blockmap)
  results.push(
    await runCase({
      id: 'test-4c-full-fallback-missing-blockmap',
      title: 'Full download fallback (warm cache, 404 .blockmap)',
      outDir,
      proxy,
      fn: async (caseDir) => {
        const res = await runStandardUpdateFlow({
          proxy,
          fromBuild: builds['bridge-old'],
          toBuild: builds['bridge-new'],
          caseDir,
          cacheMode: 'warm',
          feedReleases: [
            makeReleaseEntry(builds['bridge-new'], arch, { includeBlockmap: false }),
            makeReleaseEntry(builds['bridge-old'], arch, { includeBlockmap: true })
          ]
        })
        const summary = summarizeProxyTraffic(proxy.getRequests())
        assert(
          summary.fullRequestCount >= 1 && summary.totalExeBytes >= builds['bridge-new'].size,
          `Expected full 200 fallback after 404 blockmap, saw ${JSON.stringify(summary)}`
        )
        return res
      }
    })
  )

  // Test 5 (x64): Delayed update setting, RC channel, version picker pin + historical pre-bridge 404 fallback
  if (arch === 'x64') {
    results.push(await runTest5aDelayed({ arch, builds, outDir, proxy }))
    if (builds['bridge-rc']) {
      results.push(await runTest5bRc({ arch, builds, outDir, proxy }))
    }
    results.push(await runTest5cPickerPin({ arch, builds, outDir, proxy }))
  }

  // Test 6: Rollback — Bridge (Azure-signed, 1.4.300+e2etest) -> newer real SignPath-signed build (v1.4.305) via stable*.yml
  results.push(
    await runCase({
      id: 'test-6-rollback-bridge-to-signpath',
      title: `Rollback: bridge -> newer real SignPath-signed build via ${bridge}`,
      outDir,
      proxy,
      fn: async (caseDir) => {
        const bridgeBuild = builds['bridge-old']
        const signPathBuild = builds['real-stable']
        const res = await runStandardUpdateFlow({
          proxy,
          fromBuild: bridgeBuild,
          toBuild: signPathBuild,
          caseDir,
          cacheMode: 'cold',
          feedReleases: [
            makeReleaseEntry(signPathBuild, arch, { includeBridge: true, includeLegacy: true }),
            makeReleaseEntry(bridgeBuild, arch)
          ]
        })
        const summary = summarizeProxyTraffic(proxy.getRequests())
        assert(
          summary.manifestGets.some((m) => m.includes(bridge)),
          `Bridge rollback must read ${bridge}, saw ${JSON.stringify(summary.manifestGets)}`
        )
        return res
      }
    })
  )

  return results
}

function runTest5aDelayed({ arch, builds, outDir, proxy }) {
  return runCase({
    id: 'test-5a-delayed-update',
    title: 'Delayed update setting (held within delay, offered after aging out)',
    outDir,
    proxy,
    fn: async (caseDir) => {
      const fromBuild = builds['bridge-old']
      const toBuild = builds['bridge-new']
      await cleanInstallBuild(fromBuild)
      clearUpdaterCache()

      const oneDayAgo = new Date(Date.now() - 24 * 3600_000).toISOString()
      const tenDaysAgo = new Date(Date.now() - 10 * 24 * 3600_000).toISOString()
      const fortyDaysAgo = new Date(Date.now() - 40 * 24 * 3600_000).toISOString()

      proxy.setScenario({
        releases: [
          makeReleaseEntry(toBuild, arch, { publishedAt: oneDayAgo }),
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
            makeReleaseEntry(toBuild, arch, { publishedAt: tenDaysAgo }),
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
          userDataDir,
          proxyUrl: proxy.proxyUrl,
          relaunchLogPath: path.join(caseDir, 'relaunch.log'),
          screenshotPath: path.join(caseDir, 'post-relaunch.png')
        })
        await closeOrcaSession(verified.session)
        writeLogExcerpt(path.join(caseDir, 'updater-excerpt.log'), preLogs)
        return {
          fromVersion: fromBuild.version,
          toVersion: toBuild.version,
          heldDelayedUpdate: heldCheck.status.delayedUpdate,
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

function runTest5bRc({ arch, builds, outDir, proxy }) {
  return runCase({
    id: 'test-5b-rc-channel',
    title: 'RC channel (stable ignores RC; includePrerelease installs RC via stable.yml)',
    outDir,
    proxy,
    fn: async (caseDir) => {
      const fromBuild = builds['bridge-old']
      const rcBuild = builds['bridge-rc']
      await cleanInstallBuild(fromBuild)
      clearUpdaterCache()
      proxy.setScenario({
        releases: [
          makeReleaseEntry(rcBuild, arch, {
            prerelease: true,
            includeLegacy: false,
            includeBridge: true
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
          userDataDir,
          proxyUrl: proxy.proxyUrl,
          relaunchLogPath: path.join(caseDir, 'relaunch.log'),
          screenshotPath: path.join(caseDir, 'post-relaunch.png')
        })
        await closeOrcaSession(verified.session)
        writeLogExcerpt(path.join(caseDir, 'updater-excerpt.log'), preLogs)
        return {
          fromVersion: fromBuild.version,
          toVersion: rcBuild.version,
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

function runTest5cPickerPin({ arch, builds, outDir, proxy }) {
  const { legacy, bridge } = manifestNamesForArch(arch)
  return runCase({
    id: 'test-5c-version-picker-pin',
    title:
      'Version picker list + pinned downgrade (stable.yml) + historical pre-bridge pin (404 -> latest.yml)',
    outDir,
    proxy,
    fn: async (caseDir) => {
      const startBuild = builds['bridge-new']
      const olderBridge = builds['bridge-old']
      const preBridgeReal = builds['real-stable']
      await cleanInstallBuild(startBuild)
      clearUpdaterCache()

      proxy.setScenario({
        releases: [
          makeReleaseEntry(preBridgeReal, arch, { includeBridge: false, includeLegacy: true }),
          makeReleaseEntry(startBuild, arch, { includeBridge: true, includeLegacy: true }),
          makeReleaseEntry(olderBridge, arch, { includeBridge: true, includeLegacy: false })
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
        const hop1 = await driveQuitAndInstallAndVerify({
          session,
          expectedVersion: olderBridge.version,
          userDataDir,
          proxyUrl: proxy.proxyUrl,
          relaunchLogPath: path.join(caseDir, 'hop1-relaunch.log')
        })

        const hop2Session = hop1.session
        try {
          const pinCheck2 = await driveUpdaterCheck(hop2Session.page, {
            channel: 'stable',
            targetTag: preBridgeReal.tag
          })
          assert(
            !pinCheck2.timedOut &&
              pinCheck2.status?.state === 'available' &&
              pinCheck2.status?.version === preBridgeReal.version,
            `Historical pre-bridge pin check failed: ${JSON.stringify(pinCheck2)}`
          )
          const pinDl2 = await driveUpdaterDownload(hop2Session.page)
          assert(
            !pinDl2.timedOut && pinDl2.status?.state === 'downloaded',
            `Historical pre-bridge pin download failed: ${JSON.stringify(pinDl2)}`
          )
          const logs2 = extractUpdaterLogs(hop2Session.logLines)
          const hop2 = await driveQuitAndInstallAndVerify({
            session: hop2Session,
            expectedVersion: preBridgeReal.version,
            userDataDir,
            proxyUrl: proxy.proxyUrl,
            relaunchLogPath: path.join(caseDir, 'hop2-relaunch.log'),
            screenshotPath: path.join(caseDir, 'post-historical-pin.png')
          })
          await closeOrcaSession(hop2.session)
          writeLogExcerpt(path.join(caseDir, 'updater-excerpt.log'), [
            '=== Hop 1 (pinned downgrade to bridge) ===',
            ...logs1,
            '=== Hop 2 (pinned pre-bridge 404 fallback) ===',
            ...logs2
          ])
          const summary = summarizeProxyTraffic(proxy.getRequests())
          assert(
            summary.manifestHeads.some((h) => h.includes(bridge) && h.includes('(404)')),
            `Expected HEAD ${bridge} 404 before historical latest.yml fallback, saw ${JSON.stringify(summary.manifestHeads)}`
          )
          assert(
            summary.manifestGets.some((g) => g.includes(legacy)),
            `Expected fallback GET ${legacy} for historical pre-bridge tag, saw ${JSON.stringify(summary.manifestGets)}`
          )
          return {
            fromVersion: startBuild.version,
            toVersion: `${olderBridge.version} -> ${preBridgeReal.version}`,
            listedTags: tags,
            runningVersionAfter: hop2.runningVersion,
            updaterLogExcerpt: [...logs1.slice(-12), ...logs2.slice(-15)]
          }
        } catch (err) {
          await closeOrcaSession(hop2Session)
          throw err
        }
      } catch (err) {
        await closeOrcaSession(session)
        throw err
      }
    }
  })
}
