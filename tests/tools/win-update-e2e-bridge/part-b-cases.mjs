// Part B E2E cases (uses the single SignPath release-signed test bridge build).
// - Test 6b: Forward rollback from Azure bridge -> higher dual-trust SignPath bridge via stable.yml -> forward update to Azure via stable.yml on auto-relaunched process.
// - Test 8: Real current stable -> SignPath-signed test bridge via latest.yml.
// - Test 9a (current real stable v1.4.306, warm differential) & Test 9b (skipper v1.4.305, cold full):
//   Full two-hop chain in ONE sitting using PR #63803's EXACT freeze-windows-legacy-manifests.mjs output served unchanged,
//   running Hop 2 directly on the automatically NSIS-relaunched bridge process via named-pipe RPC.

import { readFileSync, writeFileSync } from 'node:fs'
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
  resolveCaseUserDataDir,
  seedWarmUpdaterCache,
  writeLogExcerpt
} from './app-updater-driver.mjs'
import { runWrongPublisherOnBuildCase } from './negative-control-cases.mjs'
import { driveRpcUpdaterCheck, driveRpcUpdaterDownload } from './runtime-rpc-client.mjs'
import {
  assert,
  assertHopDownloadedExe,
  assertHopFetchedManifest,
  assertSignatureVerificationRan,
  buildFrozenLegacyManifest,
  extractUpdaterLogs,
  loadManifestText,
  makeReleaseEntry,
  manifestNamesForArch,
  runCase,
  runStandardUpdateFlow,
  summarizeProxyTraffic
} from './scenario-runner.mjs'

async function runFullChainCase({
  id,
  title,
  startBuild,
  spBridge,
  azureLatest,
  arch,
  cacheMode,
  frozen,
  outDir,
  proxy
}) {
  const { legacy, bridge, exe } = manifestNamesForArch(arch)
  return runCase({
    id,
    title,
    outDir,
    proxy,
    fn: async (caseDir) => {
      await cleanInstallBuild(startBuild)
      assertInstalledPublisherNames(startBuild.publisherName)
      if (cacheMode === 'warm') {
        seedWarmUpdaterCache(startBuild)
      } else {
        clearUpdaterCache()
      }

      writeFileSync(path.join(caseDir, `frozen-${legacy}`), frozen.frozenYaml, 'utf8')

      // Single constant post-switch feed served unchanged across both hops.
      proxy.setScenario({
        releases: [
          makeReleaseEntry(azureLatest, arch, {
            includeBridge: true,
            includeLegacy: true,
            legacyManifestOverride: frozen.frozenYaml,
            publishedAt: new Date(Date.now() - 5 * 24 * 3600_000).toISOString()
          }),
          makeReleaseEntry(spBridge, arch, {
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

      const userDataDir = resolveCaseUserDataDir(caseDir)
      const hop1Session = await launchOrcaForUpdater({
        userDataDir,
        proxyUrl: proxy.proxyUrl,
        logPath: path.join(caseDir, 'hop1-main.log'),
        seedProfile: true
      })

      let hop1Verified = null
      try {
        assert(
          hop1Session.runningVersion === startBuild.version,
          `Hop 1 start version mismatch: ${hop1Session.runningVersion}`
        )
        const h1Check = await driveUpdaterCheck(hop1Session.page)
        assert(
          !h1Check.timedOut &&
            h1Check.status?.state === 'available' &&
            h1Check.status?.version === frozen.frozenVersion,
          `Hop 1 expected available ${frozen.frozenVersion} from frozen ${legacy}, got ${JSON.stringify(h1Check)}`
        )
        const h1Dl = await driveUpdaterDownload(hop1Session.page)
        assert(
          !h1Dl.timedOut && h1Dl.status?.state === 'downloaded',
          `Hop 1 download failed: ${JSON.stringify(h1Dl)}`
        )
        const h1Logs = extractUpdaterLogs(hop1Session.logLines)
        assertSignatureVerificationRan(h1Logs, `${id} hop 1`)
        const h1Requests = proxy.getRequests()
        hop1Verified = await driveQuitAndInstallAndVerify({
          session: hop1Session,
          expectedVersion: spBridge.version,
          expectedPublishers: spBridge.publisherName,
          userDataDir,
          markerRepoName: hop1Session.markerRepoName
        })
        const hop1RelaunchedPid = hop1Verified.relaunchedPid

        // Verify Hop 1 fetched frozen latest.yml on azureLatest tag and downloaded SignPath bridge EXE bytes (NOT azureLatest EXE).
        assertHopFetchedManifest(h1Requests, {
          tag: azureLatest.tag,
          manifestName: legacy,
          requireUpdaterNoCache: true
        })
        assertHopDownloadedExe(h1Requests, {
          tag: frozen.frozenBridgeTag,
          exeName: exe,
          minBytes: cacheMode === 'warm' ? 1 : spBridge.size
        })
        const h1Summary = summarizeProxyTraffic(h1Requests)
        assert(
          !h1Summary.exeTransfers.some((t) => t.tag === azureLatest.tag),
          `Hop 1 must download SignPath bridge (${frozen.frozenBridgeTag}), not ${azureLatest.tag}: ${JSON.stringify(h1Summary.exeTransfers)}`
        )
        if (cacheMode === 'warm') {
          assert(
            h1Summary.rangeRequestCount >= 1 && h1Summary.fullRequestCount === 0,
            `Hop 1 warm frozen-absolute-URL transfer expected 206 ranges without 200 full, saw ranges=${h1Summary.rangeRequestCount}, full=${h1Summary.fullRequestCount}`
          )
        } else {
          assert(
            h1Summary.fullRequestCount >= 1 && h1Summary.totalExeBytes >= spBridge.size,
            `Hop 1 cold frozen-absolute-URL transfer expected full 200 GET >= ${spBridge.size}B, saw ${JSON.stringify(h1Summary)}`
          )
        }

        // Hop 2 runs DIRECTLY on the automatically NSIS-relaunched SignPath bridge process via named-pipe RPC
        // against the EXACT SAME UNCHANGED post-switch feed.
        const h2RequestStart = proxy.getRequests().length
        const h2Check = await driveRpcUpdaterCheck(hop1Verified.rpcRuntime.metadata, {})
        assert(
          !h2Check.timedOut &&
            h2Check.status?.state === 'available' &&
            h2Check.status?.version === azureLatest.version,
          `Hop 2 expected available ${azureLatest.version} from ${bridge} on auto-relaunched bridge, got ${JSON.stringify(h2Check)}`
        )
        const h2Dl = await driveRpcUpdaterDownload(hop1Verified.rpcRuntime.metadata)
        assert(
          !h2Dl.timedOut && h2Dl.status?.state === 'downloaded',
          `Hop 2 download failed on auto-relaunched bridge: ${JSON.stringify(h2Dl)}`
        )
        const hop2Verified = await driveQuitAndInstallAndVerify({
          rpcRuntime: hop1Verified.rpcRuntime,
          expectedVersion: azureLatest.version,
          expectedPublishers: azureLatest.publisherName,
          userDataDir,
          markerRepoName: hop1Session.markerRepoName
        })
        hop1Verified = null
        await hop2Verified.stopRelaunched()

        const h2Requests = proxy.getRequests().slice(h2RequestStart)
        assertHopFetchedManifest(h2Requests, {
          tag: azureLatest.tag,
          manifestName: bridge,
          requireUpdaterNoCache: true
        })
        assertHopDownloadedExe(h2Requests, {
          tag: azureLatest.tag,
          exeName: exe,
          minBytes: 1
        })
        const h2Summary = summarizeProxyTraffic(h2Requests)
        const appLogs = extractUpdaterLogs(readAppLogsFromUserData(userDataDir))

        writeLogExcerpt(path.join(caseDir, 'updater-excerpt.log'), [
          '=== Hop 1 (pre-bridge -> frozen latest.yml absolute URL -> SignPath bridge) ===',
          ...h1Logs,
          '=== Hop 2 (auto-relaunched SignPath bridge -> stable.yml -> Azure build) ===',
          ...appLogs
        ])

        return {
          fromVersion: startBuild.version,
          toVersion: `${spBridge.version} -> ${azureLatest.version}`,
          fromSigner: startBuild.signature.Subject,
          toSigner: `${spBridge.signature.Subject} -> ${azureLatest.signature.Subject}`,
          hop1RelaunchedPid,
          relaunchedPid: hop2Verified.relaunchedPid,
          relaunchedGraphStatus: hop2Verified.relaunchedGraphStatus,
          relaunchedAliveAfter4s: hop2Verified.relaunchedAliveAfter4s,
          toPublishers: hop2Verified.installedPublishers,
          hop1ProxySummary: h1Summary,
          hop2ProxySummary: h2Summary,
          runningVersionAfter: hop2Verified.runningVersion,
          updaterLogExcerpt: [...h1Logs.slice(-15), ...appLogs.slice(-15)]
        }
      } catch (err) {
        await (hop1Verified ? hop1Verified.stopRelaunched() : closeOrcaSession(hop1Session))
        throw err
      }
    }
  })
}

export async function runPartBCases({
  arch,
  builds,
  outDir,
  proxy,
  freezeHelperPath,
  verifySourceDir,
  arm64BridgeManifestPath
}) {
  const { legacy, bridge, exe } = manifestNamesForArch(arch)
  const realStable = builds['real-stable']
  const skipperStable = builds['skipper-stable']
  const bridgeOld = builds['bridge-old']
  const spBridge = builds['signpath-bridge']
  const azureLatest = builds['azure-latest']

  if (!realStable || !skipperStable || !bridgeOld || !spBridge || !azureLatest) {
    throw new Error(
      `Part B requires real-stable, skipper-stable, bridge-old, signpath-bridge, and azure-latest; found ${Object.keys(builds).join(', ')}`
    )
  }
  if (!arm64BridgeManifestPath) {
    throw new Error('Part B requires --arm64-bridge-manifest for complete PR #63803 freeze inputs')
  }
  const arm64ManifestText = readFileSync(arm64BridgeManifestPath, 'utf8')
  const frozen = buildFrozenLegacyManifest({
    bridgeBuild: spBridge,
    arm64ManifestText,
    arch,
    tempDir: path.join(outDir, 'freeze-helper-work'),
    freezeHelperPath,
    verifySourceDir
  })

  const results = []

  // Test 3b-signpath: Negative control against the ACTUAL SignPath release-signed test bridge B
  // (valid-chain wrong publisher CN with valid SHA-512 must be refused with specific owner-mismatch error).
  results.push(
    await runWrongPublisherOnBuildCase({
      id: 'test-3b-signpath-bridge-rejects-wrong-publisher',
      title: `Negative control: real SignPath bridge B (${spBridge.version}) -> valid wrong-publisher CN via ${bridge} MUST REFUSE`,
      fromBuild: spBridge,
      templateBuild: azureLatest,
      targetVersion: '1.4.906+e2etest',
      arch,
      outDir,
      proxy
    })
  )

  // Test 6b: Forward rollback from Azure bridge -> higher dual-trust SignPath bridge -> forward update to Azure
  results.push(
    await runCase({
      id: 'test-6b-rollback-to-dual-trust-signpath-then-forward',
      title: `Rollback (Part B): Azure -> higher dual-trust SignPath (${spBridge.version}) -> forward to Azure (${azureLatest.version})`,
      outDir,
      proxy,
      fn: async (caseDir) => {
        await cleanInstallBuild(bridgeOld)
        assertInstalledPublisherNames(bridgeOld.publisherName)
        clearUpdaterCache()
        const decoyLegacy = loadManifestText(bridgeOld, legacy)

        proxy.setScenario({
          releases: [
            makeReleaseEntry(spBridge, arch, {
              includeBridge: true,
              includeLegacy: true,
              legacyManifestOverride: decoyLegacy
            }),
            makeReleaseEntry(bridgeOld, arch)
          ]
        })

        const userDataDir = resolveCaseUserDataDir(caseDir)
        const session = await launchOrcaForUpdater({
          userDataDir,
          proxyUrl: proxy.proxyUrl,
          logPath: path.join(caseDir, 'hop1-main.log'),
          seedProfile: true
        })
        let hop1 = null
        try {
          const c1 = await driveUpdaterCheck(session.page)
          assert(
            !c1.timedOut &&
              c1.status?.state === 'available' &&
              c1.status?.version === spBridge.version,
            `Expected forward rollback to ${spBridge.version}, got ${JSON.stringify(c1)}`
          )
          const d1 = await driveUpdaterDownload(session.page)
          assert(
            !d1.timedOut && d1.status?.state === 'downloaded',
            `Hop 1 download failed: ${JSON.stringify(d1)}`
          )
          const h1Logs = extractUpdaterLogs(session.logLines)
          assertSignatureVerificationRan(h1Logs, 'test-6b hop 1')
          const h1ReqEnd = proxy.getRequests().length
          hop1 = await driveQuitAndInstallAndVerify({
            session,
            expectedVersion: spBridge.version,
            expectedPublishers: spBridge.publisherName,
            userDataDir,
            markerRepoName: session.markerRepoName
          })

          // Now advance the feed to Azure latest and drive Hop 2 on the automatically relaunched SignPath bridge!
          proxy.setScenario({
            releases: [
              makeReleaseEntry(azureLatest, arch, {
                includeBridge: true,
                includeLegacy: true,
                legacyManifestOverride: frozen.frozenYaml
              }),
              makeReleaseEntry(spBridge, arch)
            ]
          })
          const c2 = await driveRpcUpdaterCheck(hop1.rpcRuntime.metadata, {})
          assert(
            !c2.timedOut &&
              c2.status?.state === 'available' &&
              c2.status?.version === azureLatest.version,
            `Expected forward update from SignPath rollback to ${azureLatest.version}, got ${JSON.stringify(c2)}`
          )
          const d2 = await driveRpcUpdaterDownload(hop1.rpcRuntime.metadata)
          assert(
            !d2.timedOut && d2.status?.state === 'downloaded',
            `Hop 2 download failed: ${JSON.stringify(d2)}`
          )
          const hop2 = await driveQuitAndInstallAndVerify({
            rpcRuntime: hop1.rpcRuntime,
            expectedVersion: azureLatest.version,
            expectedPublishers: azureLatest.publisherName,
            userDataDir,
            markerRepoName: session.markerRepoName
          })
          hop1 = null
          await hop2.stopRelaunched()

          const h1Reqs = proxy.getRequests().slice(0, h1ReqEnd)
          const h2Reqs = proxy.getRequests().slice(h1ReqEnd)
          assertHopFetchedManifest(h1Reqs, {
            tag: spBridge.tag,
            manifestName: bridge,
            requireUpdaterNoCache: true
          })
          assertHopDownloadedExe(h1Reqs, {
            tag: spBridge.tag,
            exeName: exe,
            minBytes: spBridge.size
          })
          assertHopFetchedManifest(h2Reqs, {
            tag: azureLatest.tag,
            manifestName: bridge,
            requireUpdaterNoCache: true
          })
          assertHopDownloadedExe(h2Reqs, { tag: azureLatest.tag, exeName: exe, minBytes: 1 })

          const appLogs = extractUpdaterLogs(readAppLogsFromUserData(userDataDir))
          writeLogExcerpt(path.join(caseDir, 'updater-excerpt.log'), [...h1Logs, ...appLogs])
          return {
            fromVersion: bridgeOld.version,
            toVersion: `${spBridge.version} -> ${azureLatest.version}`,
            fromSigner: bridgeOld.signature.Subject,
            toSigner: `${spBridge.signature.Subject} -> ${azureLatest.signature.Subject}`,
            relaunchedPid: hop2.relaunchedPid,
            relaunchedGraphStatus: hop2.relaunchedGraphStatus,
            relaunchedAliveAfter4s: hop2.relaunchedAliveAfter4s,
            toPublishers: hop2.installedPublishers,
            runningVersionAfter: hop2.runningVersion,
            updaterLogExcerpt: [...h1Logs.slice(-12), ...appLogs.slice(-15)]
          }
        } catch (err) {
          await (hop1 ? hop1.stopRelaunched() : closeOrcaSession(session))
          throw err
        }
      }
    })
  )

  // Test 8: Real current stable (SignPath) -> SignPath-signed test bridge via latest.yml
  results.push(
    await runCase({
      id: 'test-8-real-stable-to-signpath-bridge',
      title: `Real current stable (${realStable.version}) -> SignPath-signed test bridge (${spBridge.version}) via ${legacy}`,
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
            makeReleaseEntry(realStable, arch, {
              tagOverride: realStable.tag,
              includeLegacy: true,
              includeBridge: false
            })
          ]
        })
        const reqs = proxy.getRequests()
        assertHopFetchedManifest(reqs, {
          tag: spBridge.tag,
          manifestName: legacy,
          requireUpdaterNoCache: true
        })
        assertHopDownloadedExe(reqs, { tag: spBridge.tag, exeName: exe, minBytes: 1 })
        return res
      }
    })
  )

  // Test 9a: Full chain from current real stable (v1.4.306), warm differential on frozen absolute URL
  results.push(
    await runFullChainCase({
      id: 'test-9a-full-chain-current-stable-warm',
      title: `Full chain (current ${realStable.version}, warm): frozen ${legacy} -> SignPath bridge -> ${bridge} -> Azure`,
      startBuild: realStable,
      spBridge,
      azureLatest,
      arch,
      cacheMode: 'warm',
      frozen,
      outDir,
      proxy
    })
  )

  // Test 9b: Full chain from skipper stable (v1.4.305), cold full download on frozen absolute URL
  results.push(
    await runFullChainCase({
      id: 'test-9b-full-chain-skipper-stable-cold',
      title: `Full chain (skipper ${skipperStable.version}, cold): frozen ${legacy} -> SignPath bridge -> ${bridge} -> Azure`,
      startBuild: skipperStable,
      spBridge,
      azureLatest,
      arch,
      cacheMode: 'cold',
      frozen,
      outDir,
      proxy
    })
  )

  return results
}
