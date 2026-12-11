// Part A E2E cases (free — Azure-signed e2etest bridge builds + real SignPath-signed stable from GitHub).

import {
  runTest5aDelayed,
  runTest5bRc,
  runTest5cPickerBridgeDowngrade,
  runTest5dPickerHistoricalPreBridge
} from './channel-and-pin-cases.mjs'
import { runNegativeControlCases } from './negative-control-cases.mjs'
import {
  assert,
  assertHopDownloadedExe,
  assertHopFetchedManifest,
  loadManifestText,
  makeReleaseEntry,
  manifestNamesForArch,
  runCase,
  runStandardUpdateFlow,
  summarizeProxyTraffic
} from './scenario-runner.mjs'

export async function runPartACases({ arch, builds, outDir, proxy }) {
  const { legacy, bridge, exe } = manifestNamesForArch(arch)
  const decoyLegacy = loadManifestText(builds['bridge-old'], legacy)
  const results = []

  // Test 1: Bridge -> newer bridge via stable*.yml (deliberately stale decoy served as latest*.yml)
  results.push(
    await runCase({
      id: 'test-1-bridge-to-bridge',
      title: `Bridge -> newer bridge via ${bridge} (divergent ${legacy} decoy)`,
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
              includeLegacy: true,
              includeBridge: true,
              legacyManifestOverride: decoyLegacy
            }),
            makeReleaseEntry(builds['bridge-old'], arch)
          ]
        })
        const reqs = proxy.getRequests()
        assertHopFetchedManifest(reqs, {
          tag: builds['bridge-new'].tag,
          manifestName: bridge,
          requireUpdaterNoCache: true
        })
        assertHopDownloadedExe(reqs, {
          tag: builds['bridge-new'].tag,
          exeName: exe,
          minBytes: builds['bridge-new'].size
        })
        const summary = summarizeProxyTraffic(reqs)
        assert(
          !summary.manifestGets.some((m) => m.pathname.endsWith(`/${legacy}`) && m.isUpdaterQuery),
          `Bridge updater must not read ${legacy}, saw ${JSON.stringify(summary.manifestGets)}`
        )
        return res
      }
    })
  )

  // Test 2: Bridge -> Azure-signed build via stable*.yml (divergent decoy served as latest*.yml)
  results.push(
    await runCase({
      id: 'test-2-bridge-to-azure',
      title: `Bridge -> Azure-signed build via ${bridge} (divergent ${legacy} decoy)`,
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
              includeLegacy: true,
              includeBridge: true,
              legacyManifestOverride: decoyLegacy
            }),
            makeReleaseEntry(builds['bridge-new'], arch)
          ]
        })
        const reqs = proxy.getRequests()
        assertHopFetchedManifest(reqs, {
          tag: builds['azure-latest'].tag,
          manifestName: bridge,
          requireUpdaterNoCache: true
        })
        assertHopDownloadedExe(reqs, {
          tag: builds['azure-latest'].tag,
          exeName: exe,
          minBytes: builds['azure-latest'].size
        })
        return res
      }
    })
  )

  // Tests 3a, 3b, 3c, 3d: Negative security controls (pre-bridge, bridge, Azure wrong publisher + bad checksum)
  results.push(...(await runNegativeControlCases({ arch, builds, outDir, proxy })))

  // Test 4a: Differential blockmap download (warm cache: installer.exe + current.blockmap)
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
            makeReleaseEntry(builds['bridge-new'], arch, {
              includeBlockmap: true,
              legacyManifestOverride: decoyLegacy
            }),
            makeReleaseEntry(builds['bridge-old'], arch, { includeBlockmap: true })
          ]
        })
        const reqs = proxy.getRequests()
        const summary = summarizeProxyTraffic(reqs)
        assertHopFetchedManifest(reqs, {
          tag: builds['bridge-new'].tag,
          manifestName: bridge,
          requireUpdaterNoCache: true
        })
        assert(
          summary.blockmapGets.some((b) => b.status === 302 || b.status === 200),
          `Expected successful .blockmap fetch, saw ${JSON.stringify(summary.blockmapGets)}`
        )
        assert(
          summary.rangeRequestCount >= 1 && summary.fullRequestCount === 0,
          `Expected differential 206 Range requests without full 200 GET, saw ranges=${summary.rangeRequestCount}, full=${summary.fullRequestCount}`
        )
        assert(
          summary.totalExeBytes > 0 && summary.totalExeBytes < builds['bridge-new'].size,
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
            makeReleaseEntry(builds['bridge-new'], arch, {
              includeBlockmap: true,
              legacyManifestOverride: decoyLegacy
            }),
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

  // Test 4c: Full download fallback (warm cache + explicit 404 .blockmap)
  results.push(
    await runCase({
      id: 'test-4c-full-fallback-missing-blockmap',
      title: 'Full download fallback (warm cache, explicit 404 .blockmap -> full 200 GET)',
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
            makeReleaseEntry(builds['bridge-new'], arch, {
              includeBlockmap: false,
              legacyManifestOverride: decoyLegacy
            }),
            makeReleaseEntry(builds['bridge-old'], arch, { includeBlockmap: true })
          ]
        })
        const summary = summarizeProxyTraffic(proxy.getRequests())
        assert(
          summary.blockmapGets.some(
            (b) => b.pathname.endsWith(`${exe}.blockmap`) && b.status === 404
          ),
          `Expected explicit 404 on missing ${exe}.blockmap before full fallback, saw ${JSON.stringify(summary.blockmapGets)}`
        )
        assert(
          summary.fullRequestCount >= 1 && summary.totalExeBytes >= builds['bridge-new'].size,
          `Expected full 200 fallback after 404 blockmap, saw ${JSON.stringify(summary)}`
        )
        return res
      }
    })
  )

  // Test 4d: Warm installer.exe without cached current.blockmap.
  // Installed old build keeps its full suffix (v1.4.900+e2etest); new release uses core tag (v1.4.901)
  // so Provider.getBlockMapFiles substitutes oldVersion (1.4.900+e2etest) for newVersion (1.4.901) and
  // resolves DISTINCT old (v1.4.900+e2etest) and new (v1.4.901) .blockmap URLs with 206 ranges and 0 full 200 GETs.
  results.push(
    await runCase({
      id: 'test-4d-warm-exe-without-cached-blockmap',
      title:
        'Warm installer.exe without cached current.blockmap (distinct old+new blockmap URLs, 206 only)',
      outDir,
      proxy,
      fn: async (caseDir) => {
        const oldInstalledTag = builds['bridge-old'].tag
        const newCoreVer = builds['bridge-new'].version.replace(/\+.*$/, '')
        const newCoreTag = `v${newCoreVer}`
        const coreNewManifest = loadManifestText(builds['bridge-new'], bridge).replace(
          /^version: .+$/m,
          `version: ${newCoreVer}`
        )
        const res = await runStandardUpdateFlow({
          proxy,
          fromBuild: builds['bridge-old'],
          toBuild: builds['bridge-new'],
          expectedOfferedVersion: newCoreVer,
          caseDir,
          cacheMode: 'warm-no-blockmap',
          feedReleases: [
            makeReleaseEntry(builds['bridge-new'], arch, {
              tagOverride: newCoreTag,
              includeBlockmap: true,
              bridgeManifestOverride: coreNewManifest,
              legacyManifestOverride: decoyLegacy
            }),
            makeReleaseEntry(builds['bridge-old'], arch, {
              tagOverride: oldInstalledTag,
              includeBlockmap: true
            })
          ]
        })
        const reqs = proxy.getRequests()
        const summary = summarizeProxyTraffic(reqs)
        assertHopFetchedManifest(reqs, {
          tag: newCoreTag,
          manifestName: bridge,
          requireUpdaterNoCache: true
        })
        const okBlockmaps = summary.blockmapGets.filter((b) => b.status === 302 || b.status === 200)
        const sawOldMap = okBlockmaps.some((b) =>
          decodeURIComponent(b.pathname).includes(
            `/releases/download/${oldInstalledTag}/${exe}.blockmap`
          )
        )
        const sawNewMap = okBlockmaps.some((b) =>
          decodeURIComponent(b.pathname).includes(
            `/releases/download/${newCoreTag}/${exe}.blockmap`
          )
        )
        assert(
          sawOldMap && sawNewMap,
          `Expected DISTINCT old (${oldInstalledTag}) and new (${newCoreTag}) .blockmap GETs, saw ${JSON.stringify(summary.blockmapGets)}`
        )
        assert(
          summary.rangeRequestCount >= 1 && summary.fullRequestCount === 0,
          `Expected ranged differential transfer with zero full 200 GETs, saw ranges=${summary.rangeRequestCount}, full=${summary.fullRequestCount}`
        )
        assert(
          summary.totalExeBytes > 0 && summary.totalExeBytes < builds['bridge-new'].size,
          `Expected differential bytes (${summary.totalExeBytes}) < full size (${builds['bridge-new'].size})`
        )
        return res
      }
    })
  )

  // Test 5 (x64): Delayed update setting, RC channel, and two independent renderer IPC version picker cases
  if (arch === 'x64') {
    results.push(await runTest5aDelayed({ arch, builds, outDir, proxy, decoyLegacy }))
    results.push(await runTest5bRc({ arch, builds, outDir, proxy, decoyLegacy }))
    results.push(await runTest5cPickerBridgeDowngrade({ arch, builds, outDir, proxy }))
    results.push(await runTest5dPickerHistoricalPreBridge({ arch, builds, outDir, proxy }))
  }

  // Test 6 (Part A): Synthetic pinned downgrade only (synthesizes stable*.yml for pre-bridge SignPath release)
  results.push(
    await runCase({
      id: 'test-6-synthetic-pinned-downgrade',
      title: `Synthetic pinned downgrade (Part A): dual-trust bridge -> genuine SignPath build via synthesized ${bridge}`,
      outDir,
      proxy,
      fn: async (caseDir) => {
        const bridgeBuild = builds['bridge-new']
        const signPathBuild = builds['real-stable']
        const res = await runStandardUpdateFlow({
          proxy,
          fromBuild: bridgeBuild,
          toBuild: signPathBuild,
          caseDir,
          cacheMode: 'cold',
          checkOptions: { channel: 'stable', targetTag: signPathBuild.tag },
          feedReleases: [
            makeReleaseEntry(bridgeBuild, arch),
            makeReleaseEntry(signPathBuild, arch, {
              tagOverride: signPathBuild.tag,
              includeBridge: true,
              includeLegacy: false,
              allowAliasSynthesis: true
            })
          ]
        })
        const reqs = proxy.getRequests()
        assertHopFetchedManifest(reqs, {
          tag: signPathBuild.tag,
          manifestName: bridge,
          requireUpdaterNoCache: true
        })
        assertHopDownloadedExe(reqs, {
          tag: signPathBuild.tag,
          exeName: exe,
          minBytes: signPathBuild.size
        })
        return res
      }
    })
  )

  return results
}
