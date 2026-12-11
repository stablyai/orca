// Part B E2E cases (uses the single SignPath release-signed test bridge build).
// Tests 8 & 9: real current stable -> SignPath bridge via latest.yml, and full two-hop chain
// (real current stable -> frozen latest.yml absolute URL -> SignPath bridge -> stable.yml -> Azure) in one sitting.

import { writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  cleanInstallBuild,
  closeOrcaSession,
  driveQuitAndInstallAndVerify,
  driveUpdaterCheck,
  driveUpdaterDownload,
  launchOrcaForUpdater,
  seedWarmUpdaterCache,
  writeLogExcerpt
} from './app-updater-driver.mjs'
import {
  assert,
  buildFrozenLegacyManifest,
  extractUpdaterLogs,
  makeReleaseEntry,
  manifestNamesForArch,
  runCase,
  runStandardUpdateFlow,
  summarizeProxyTraffic
} from './scenario-runner.mjs'

export async function runPartBCases({ arch, builds, outDir, proxy }) {
  const { legacy, bridge } = manifestNamesForArch(arch)
  const realStable = builds['real-stable']
  const spBridge = builds['signpath-bridge']
  const azureLatest = builds['azure-latest']
  if (!realStable || !spBridge || !azureLatest) {
    throw new Error(
      `Part B requires real-stable, signpath-bridge, and azure-latest in catalog; found ${Object.keys(builds).join(', ')}`
    )
  }

  const results = []

  // Test 8: Real current stable (SignPath) -> SignPath-signed test bridge via latest.yml
  results.push(
    await runCase({
      id: 'test-8-real-stable-to-signpath-bridge',
      title: `Real current stable -> SignPath-signed test bridge via ${legacy}`,
      outDir,
      proxy,
      fn: async (caseDir) => {
        const res = await runStandardUpdateFlow({
          proxy,
          fromBuild: realStable,
          toBuild: spBridge,
          caseDir,
          cacheMode: 'warm',
          feedReleases: [
            makeReleaseEntry(spBridge, arch, { includeLegacy: true, includeBridge: true }),
            makeReleaseEntry(realStable, arch, { includeLegacy: true, includeBridge: false })
          ]
        })
        const summary = summarizeProxyTraffic(proxy.getRequests())
        assert(
          summary.manifestGets.some((m) => m.includes(legacy)),
          `Real stable must read ${legacy}, saw ${JSON.stringify(summary.manifestGets)}`
        )
        return res
      }
    })
  )

  // Test 9: Full chain in ONE sitting — real stable -> frozen latest.yml (absolute URL to SignPath bridge) -> bridge -> stable.yml -> Azure build
  results.push(
    await runCase({
      id: 'test-9-full-chain-frozen-latest-to-azure',
      title: `Full chain (one sitting): real stable -> frozen ${legacy} (absolute URL) -> SignPath bridge -> ${bridge} -> Azure`,
      outDir,
      proxy,
      fn: async (caseDir) => {
        await cleanInstallBuild(realStable)
        seedWarmUpdaterCache(realStable)

        const frozenLegacyYaml = buildFrozenLegacyManifest(spBridge, arch, caseDir)
        writeFileSync(path.join(caseDir, `frozen-${legacy}`), frozenLegacyYaml, 'utf8')

        // Single constant post-switch feed used unchanged across both hops.
        proxy.setScenario({
          releases: [
            makeReleaseEntry(azureLatest, arch, {
              includeBridge: true,
              includeLegacy: true,
              legacyManifestOverride: frozenLegacyYaml,
              publishedAt: new Date(Date.now() - 5 * 24 * 3600_000).toISOString()
            }),
            makeReleaseEntry(spBridge, arch, {
              includeBridge: true,
              includeLegacy: true,
              publishedAt: new Date(Date.now() - 10 * 24 * 3600_000).toISOString()
            }),
            makeReleaseEntry(realStable, arch, {
              includeBridge: false,
              includeLegacy: true,
              publishedAt: new Date(Date.now() - 20 * 24 * 3600_000).toISOString()
            })
          ]
        })

        const userDataDir = path.join(caseDir, 'user-data')
        const hop1Session = await launchOrcaForUpdater({
          userDataDir,
          proxyUrl: proxy.proxyUrl,
          logPath: path.join(caseDir, 'hop1-main.log'),
          seedProfile: true
        })

        let hop2Session = null
        try {
          assert(
            hop1Session.runningVersion === realStable.version,
            `Hop 1 start version mismatch: ${hop1Session.runningVersion}`
          )
          const h1Check = await driveUpdaterCheck(hop1Session.page)
          assert(
            !h1Check.timedOut &&
              h1Check.status?.state === 'available' &&
              h1Check.status?.version === spBridge.version,
            `Hop 1 expected available ${spBridge.version} from frozen ${legacy}, got ${JSON.stringify(h1Check)}`
          )
          const h1Dl = await driveUpdaterDownload(hop1Session.page)
          assert(
            !h1Dl.timedOut && h1Dl.status?.state === 'downloaded',
            `Hop 1 download failed: ${JSON.stringify(h1Dl)}`
          )
          const h1Logs = extractUpdaterLogs(hop1Session.logLines)
          const h1Requests = proxy.getRequests()
          const hop1Verified = await driveQuitAndInstallAndVerify({
            session: hop1Session,
            expectedVersion: spBridge.version,
            userDataDir,
            proxyUrl: proxy.proxyUrl,
            relaunchLogPath: path.join(caseDir, 'hop2-main.log'),
            screenshotPath: path.join(caseDir, 'after-hop1-bridge.png')
          })
          hop2Session = hop1Verified.session

          const h1Summary = summarizeProxyTraffic(h1Requests)
          assert(
            h1Summary.manifestGets.some(
              (m) => m.includes(encodeURIComponent(azureLatest.tag)) && m.includes(legacy)
            ),
            `Hop 1 should read frozen ${azureLatest.tag}/${legacy}, saw ${JSON.stringify(h1Summary.manifestGets)}`
          )
          assert(
            h1Requests.some(
              (r) =>
                r.path.includes(encodeURIComponent(spBridge.tag)) &&
                r.path.endsWith(spBridge.exeName)
            ),
            `Hop 1 should download SignPath bridge via absolute URL under ${spBridge.tag}`
          )

          // Hop 2 on the exact same post-switch feed: SignPath bridge -> stable.yml -> Azure build.
          const h2RequestStart = proxy.getRequests().length
          const h2Check = await driveUpdaterCheck(hop2Session.page)
          assert(
            !h2Check.timedOut &&
              h2Check.status?.state === 'available' &&
              h2Check.status?.version === azureLatest.version,
            `Hop 2 expected available ${azureLatest.version} from ${bridge}, got ${JSON.stringify(h2Check)}`
          )
          const h2Dl = await driveUpdaterDownload(hop2Session.page)
          assert(
            !h2Dl.timedOut && h2Dl.status?.state === 'downloaded',
            `Hop 2 download failed: ${JSON.stringify(h2Dl)}`
          )
          const h2Logs = extractUpdaterLogs(hop2Session.logLines)
          const h2Requests = proxy.getRequests().slice(h2RequestStart)
          const hop2Verified = await driveQuitAndInstallAndVerify({
            session: hop2Session,
            expectedVersion: azureLatest.version,
            userDataDir,
            proxyUrl: proxy.proxyUrl,
            relaunchLogPath: path.join(caseDir, 'final-relaunch.log'),
            screenshotPath: path.join(caseDir, 'after-hop2-azure.png')
          })
          hop2Session = null
          await closeOrcaSession(hop2Verified.session)

          const h2Summary = summarizeProxyTraffic(h2Requests)
          assert(
            h2Summary.manifestGets.some(
              (m) => m.includes(encodeURIComponent(azureLatest.tag)) && m.includes(bridge)
            ),
            `Hop 2 should read ${azureLatest.tag}/${bridge}, saw ${JSON.stringify(h2Summary.manifestGets)}`
          )

          writeLogExcerpt(path.join(caseDir, 'updater-excerpt.log'), [
            '=== Hop 1 (real stable -> frozen latest.yml -> SignPath bridge) ===',
            ...h1Logs,
            '=== Hop 2 (SignPath bridge -> stable.yml -> Azure build) ===',
            ...h2Logs
          ])

          return {
            fromVersion: realStable.version,
            toVersion: `${spBridge.version} -> ${azureLatest.version}`,
            fromSigner: realStable.signature.Subject,
            toSigner: `${spBridge.signature.Subject} -> ${azureLatest.signature.Subject}`,
            hop1ProxySummary: h1Summary,
            hop2ProxySummary: h2Summary,
            runningVersionAfter: hop2Verified.runningVersion,
            updaterLogExcerpt: [...h1Logs.slice(-15), ...h2Logs.slice(-15)]
          }
        } catch (err) {
          await closeOrcaSession(hop2Session ?? hop1Session)
          throw err
        }
      }
    })
  )

  return results
}
