// Part A E2E cases (free — Azure-signed e2etest bridge builds + real SignPath-signed stable from GitHub).

import { runTest5aDelayed, runTest5bRc, runTest5cPickerPin } from './channel-and-pin-cases.mjs'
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
  const decoyLegacy = loadManifestText(builds['bridge-old'], legacy, bridge)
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

  // Test 4d: Warm installer.exe without cached current.blockmap (fetches blockmap(s) over HTTP)
  results.push(
    await runCase({
      id: 'test-4d-warm-exe-without-cached-blockmap',
      title: 'Warm installer.exe without cached current.blockmap (HTTP blockmap fetch)',
      outDir,
      proxy,
      fn: async (caseDir) => {
        const res = await runStandardUpdateFlow({
          proxy,
          fromBuild: builds['bridge-old'],
          toBuild: builds['bridge-new'],
          caseDir,
          cacheMode: 'warm-no-blockmap',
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
          summary.blockmapGets.some((b) => b.status === 302 || b.status === 200),
          `Expected HTTP .blockmap fetch when current.blockmap is uncached, saw ${JSON.stringify(summary.blockmapGets)}`
        )
        assert(
          summary.totalExeBytes > 0,
          `Expected installer bytes transferred, saw ${JSON.stringify(summary)}`
        )
        return res
      }
    })
  )

  // Test 5 (x64): Delayed update setting, RC channel, version picker pin + historical pre-bridge 404 fallback
  if (arch === 'x64') {
    results.push(await runTest5aDelayed({ arch, builds, outDir, proxy, decoyLegacy }))
    results.push(await runTest5bRc({ arch, builds, outDir, proxy, decoyLegacy }))
    results.push(await runTest5cPickerPin({ arch, builds, outDir, proxy, decoyLegacy }))
  }

  // Test 6: Rollback (Part A) — dual-trust bridge -> genuine SignPath stable via pinned stable*.yml
  results.push(
    await runCase({
      id: 'test-6-rollback-bridge-to-signpath',
      title: `Rollback (Part A): dual-trust bridge -> genuine SignPath build via ${bridge}`,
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
              includeLegacy: false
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
