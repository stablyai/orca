// Shared scenario builders, proxy traffic assertions, and markdown report formatting for the bridge E2E suite.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parse as parseYaml } from 'yaml'
import {
  cleanInstallBuild,
  clearUpdaterCache,
  closeOrcaSession,
  driveQuitAndInstallAndVerify,
  driveUpdaterCheck,
  driveUpdaterDownload,
  launchOrcaForUpdater,
  seedWarmUpdaterCache,
  writeLogExcerpt
} from './app-updater-driver.mjs'

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const FREEZE_HELPER = path.join(
  REPO_ROOT,
  'config',
  'scripts',
  'release',
  'publication',
  'freeze-windows-legacy-manifests.mjs'
)

export function manifestNamesForArch(arch) {
  return arch === 'arm64'
    ? {
        legacy: 'latest-arm64.yml',
        bridge: 'stable-arm64.yml',
        exe: 'orca-windows-setup-arm64.exe'
      }
    : { legacy: 'latest.yml', bridge: 'stable.yml', exe: 'orca-windows-setup.exe' }
}

export function loadManifestText(build, preferredName, fallbackName) {
  const targetPath = build.manifests[preferredName] ?? build.manifests[fallbackName]
  if (!targetPath || !existsSync(targetPath)) {
    throw new Error(`Missing manifest ${preferredName}/${fallbackName} for build ${build.id}`)
  }
  return readFileSync(targetPath, 'utf8')
}

export function makeReleaseEntry(build, arch, options = {}) {
  const { legacy, bridge, exe } = manifestNamesForArch(arch)
  const {
    includeBridge = true,
    includeLegacy = true,
    includeBlockmap = true,
    legacyManifestOverride = null,
    bridgeManifestOverride = null,
    publishedAt = new Date(Date.now() - 30 * 24 * 3600_000).toISOString(),
    prerelease = build.version.includes('-'),
    tagOverride = null
  } = options

  const baseManifest = loadManifestText(build, bridge, legacy)
  const assets = {
    [exe]: { filePath: build.installerPath }
  }
  if (includeBlockmap && build.blockmapPath && existsSync(build.blockmapPath)) {
    assets[`${exe}.blockmap`] = { filePath: build.blockmapPath }
  }
  if (includeBridge) {
    assets[bridge] = { content: bridgeManifestOverride ?? baseManifest }
  }
  if (includeLegacy) {
    assets[legacy] = { content: legacyManifestOverride ?? baseManifest }
  }
  return {
    tag: tagOverride ?? build.tag,
    version: build.version,
    prerelease,
    publishedAt,
    assets
  }
}

export function buildFrozenLegacyManifest(bridgeBuild, arch, tempDir) {
  const { legacy, exe } = manifestNamesForArch(arch)
  if (existsSync(FREEZE_HELPER)) {
    const outDir = path.join(tempDir, 'frozen-manifests')
    const fromDir = path.join(tempDir, 'bridge-src')
    mkdirSync(outDir, { recursive: true })
    mkdirSync(fromDir, { recursive: true })
    const raw = loadManifestText(
      bridgeBuild,
      legacy,
      arch === 'arm64' ? 'stable-arm64.yml' : 'stable.yml'
    )
    writeFileSync(path.join(fromDir, legacy), raw, 'utf8')
    try {
      execFileSync(
        process.execPath,
        [
          FREEZE_HELPER,
          '--bridge-tag',
          bridgeBuild.tag,
          '--from-dir',
          fromDir,
          '--out-dir',
          outDir,
          ...(arch === 'x64' ? ['--x64-only'] : [])
        ],
        { stdio: 'pipe', encoding: 'utf8' }
      )
      const frozenPath = path.join(outDir, legacy)
      if (existsSync(frozenPath)) {
        return readFileSync(frozenPath, 'utf8')
      }
    } catch {
      // Fall back to direct canonical frozen manifest generation if helper is unavailable on this branch.
    }
  }
  const encodedTag = encodeURIComponent(bridgeBuild.tag)
  const absUrl = `https://github.com/stablyai/orca/releases/download/${encodedTag}/${exe}`
  const raw = loadManifestText(
    bridgeBuild,
    legacy,
    arch === 'arm64' ? 'stable-arm64.yml' : 'stable.yml'
  )
  const parsed = parseYaml(raw)
  const releaseDate = parsed.releaseDate ?? new Date().toISOString()
  return `${[
    `version: ${bridgeBuild.version}`,
    'files:',
    `  - url: ${absUrl}`,
    `    sha512: ${bridgeBuild.sha512}`,
    `    size: ${bridgeBuild.size}`,
    ...(bridgeBuild.blockMapSize ? [`    blockMapSize: ${bridgeBuild.blockMapSize}`] : []),
    `path: ${absUrl}`,
    `sha512: ${bridgeBuild.sha512}`,
    `releaseDate: '${releaseDate}'`
  ].join('\n')}\n`
}

export function summarizeProxyTraffic(requests) {
  const manifestGets = requests
    .filter((r) => r.method === 'GET' && /\.yml$/i.test(r.path) && r.host === 'github.com')
    .map((r) => `${r.path} (${r.status})`)
  const manifestHeads = requests
    .filter((r) => r.method === 'HEAD' && /\.yml$/i.test(r.path) && r.host === 'github.com')
    .map((r) => `${r.path} (${r.status})`)
  const blockmapGets = requests
    .filter((r) => r.method === 'GET' && /\.blockmap$/i.test(r.path) && r.host === 'github.com')
    .map((r) => `${r.path} (${r.status})`)
  const exeTransfers = requests.filter(
    (r) =>
      r.method === 'GET' && /\.exe$/i.test(r.path) && r.host === 'objects.githubusercontent.com'
  )
  return {
    totalRequests: requests.length,
    manifestHeads,
    manifestGets,
    blockmapGets,
    rangeRequestCount: exeTransfers.filter((r) => r.status === 206).length,
    fullRequestCount: exeTransfers.filter((r) => r.status === 200).length,
    totalExeBytes: exeTransfers.reduce((sum, r) => sum + (r.bytesSent || 0), 0)
  }
}

export function extractUpdaterLogs(logLines) {
  return logLines.filter(
    (l) => l.includes('[autoUpdater]') || l.includes('[updater]') || l.includes('ERR_UPDATER')
  )
}

export function assert(condition, message) {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`)
  }
}

export async function runCase({ id, title, outDir, proxy, fn }) {
  const caseDir = path.join(outDir, id)
  mkdirSync(caseDir, { recursive: true })
  proxy.resetRequests()
  const startedAt = Date.now()
  console.log(`\n========== [${id}] ${title} ==========`)
  try {
    const details = await fn(caseDir)
    const requests = proxy.getRequests()
    writeFileSync(
      path.join(caseDir, 'proxy-requests.jsonl'),
      `${requests.map((r) => JSON.stringify(r)).join('\n')}\n`,
      'utf8'
    )
    const durationSec = Math.round((Date.now() - startedAt) / 100) / 10
    console.log(`[PASS] ${id} (${durationSec}s)`)
    return {
      id,
      title,
      status: 'PASS',
      durationSec,
      proxySummary: summarizeProxyTraffic(requests),
      ...details
    }
  } catch (error) {
    const requests = proxy.getRequests()
    writeFileSync(
      path.join(caseDir, 'proxy-requests.jsonl'),
      `${requests.map((r) => JSON.stringify(r)).join('\n')}\n`,
      'utf8'
    )
    const durationSec = Math.round((Date.now() - startedAt) / 100) / 10
    const message = error instanceof Error ? error.stack || error.message : String(error)
    console.error(`[FAIL] ${id} (${durationSec}s): ${message}`)
    return {
      id,
      title,
      status: 'FAIL',
      durationSec,
      error: message,
      proxySummary: summarizeProxyTraffic(requests)
    }
  }
}

export async function runStandardUpdateFlow({
  proxy,
  fromBuild,
  toBuild,
  caseDir,
  cacheMode = 'cold',
  feedReleases,
  checkOptions = undefined,
  settingsOverrides = {},
  uiOverrides = {}
}) {
  await cleanInstallBuild(fromBuild)
  if (cacheMode === 'warm') {
    seedWarmUpdaterCache(fromBuild)
  } else {
    clearUpdaterCache()
  }

  proxy.setScenario({ releases: feedReleases })
  const userDataDir = path.join(caseDir, 'user-data')
  const session = await launchOrcaForUpdater({
    userDataDir,
    proxyUrl: proxy.proxyUrl,
    logPath: path.join(caseDir, 'main.log'),
    seedProfile: true,
    settingsOverrides,
    uiOverrides
  })

  try {
    assert(
      session.runningVersion === fromBuild.version,
      `Expected initial running version ${fromBuild.version}, got ${session.runningVersion}`
    )
    const checkRes = await driveUpdaterCheck(session.page, checkOptions)
    assert(
      !checkRes.timedOut && checkRes.status?.state === 'available',
      `Expected available status for ${toBuild.version}, got ${JSON.stringify(checkRes)}`
    )
    assert(
      checkRes.status.version === toBuild.version,
      `Expected offered version ${toBuild.version}, got ${checkRes.status.version}`
    )
    const dlRes = await driveUpdaterDownload(session.page)
    assert(
      !dlRes.timedOut && dlRes.status?.state === 'downloaded',
      `Expected downloaded status for ${toBuild.version}, got ${JSON.stringify(dlRes)}`
    )
    const preInstallLogs = extractUpdaterLogs(session.logLines)
    const verified = await driveQuitAndInstallAndVerify({
      session,
      expectedVersion: toBuild.version,
      userDataDir,
      proxyUrl: proxy.proxyUrl,
      relaunchLogPath: path.join(caseDir, 'relaunch.log'),
      screenshotPath: path.join(caseDir, 'post-relaunch.png')
    })
    const postRelaunchLogs = extractUpdaterLogs(verified.session.logLines)
    await closeOrcaSession(verified.session)
    writeLogExcerpt(path.join(caseDir, 'updater-excerpt.log'), [
      '=== Pre-install updater logs ===',
      ...preInstallLogs,
      '=== Post-relaunch updater logs ===',
      ...postRelaunchLogs
    ])
    return {
      fromVersion: fromBuild.version,
      toVersion: toBuild.version,
      fromSigner: fromBuild.signature.Subject,
      toSigner: toBuild.signature.Subject,
      relaunchedPid: verified.relaunchedPid,
      relaunchedAliveAfter4s: verified.relaunchedAliveAfter4s,
      runningVersionAfter: verified.runningVersion,
      updaterLogExcerpt: preInstallLogs.slice(-25)
    }
  } catch (err) {
    writeLogExcerpt(path.join(caseDir, 'updater-excerpt.log'), extractUpdaterLogs(session.logLines))
    await closeOrcaSession(session)
    throw err
  }
}

export function renderMarkdownReport({ arch, suite, catalog, results }) {
  const passed = results.filter((r) => r.status === 'PASS')
  const failed = results.filter((r) => r.status === 'FAIL')
  const lines = [
    `# Windows Signing Bridge E2E Update Report (${arch}, ${suite})`,
    '',
    `- **Passed**: ${passed.length}/${results.length}`,
    `- **Failed**: ${failed.length}/${results.length}`,
    `- **Generated (UTC)**: ${new Date().toISOString()}`,
    '',
    '## Summary',
    '',
    '| Test | Status | Duration | Notes |',
    '| --- | --- | --- | --- |'
  ]
  for (const r of results) {
    const note =
      r.status === 'PASS'
        ? `${r.fromVersion ?? ''} -> ${r.runningVersionAfter ?? r.toVersion ?? ''} (manifests: ${(r.proxySummary?.manifestGets ?? []).join(', ')})`
        : String(r.error ?? '').split('\n')[0]
    lines.push(
      `| \`${r.id}\` (${r.title}) | **${r.status}** | ${r.durationSec}s | ${note.replaceAll('|', '\\|')} |`
    )
  }
  lines.push('', '## Build Catalog', '')
  for (const [role, b] of Object.entries(catalog.builds)) {
    lines.push(
      `- \`${role}\`: version \`${b.version}\`, signer \`${b.signature?.Subject}\`, thumbprint \`${b.signature?.Thumbprint}\`, size ${b.size} bytes`
    )
  }
  lines.push('', '## Per-test Details', '')
  for (const r of results) {
    lines.push(`### ${r.id} — ${r.title} (${r.status})`, '')
    if (r.fromVersion) {
      lines.push(`- **From**: \`${r.fromVersion}\` (${r.fromSigner ?? ''})`)
    }
    if (r.toVersion) {
      lines.push(`- **To**: \`${r.toVersion}\` (${r.toSigner ?? ''})`)
    }
    if (r.runningVersionAfter) {
      lines.push(`- **Verified running version after relaunch**: \`${r.runningVersionAfter}\``)
    }
    if (r.proxySummary) {
      lines.push(
        `- **Proxy traffic**: manifest GETs=${JSON.stringify(r.proxySummary.manifestGets)}, manifest HEADs=${JSON.stringify(r.proxySummary.manifestHeads)}, blockmap GETs=${JSON.stringify(r.proxySummary.blockmapGets)}, 206 ranges=${r.proxySummary.rangeRequestCount}, 200 full=${r.proxySummary.fullRequestCount}, exe bytes=${r.proxySummary.totalExeBytes}`
      )
    }
    if (r.error) {
      lines.push('', '```text', r.error, '```')
    }
    if (r.updaterLogExcerpt?.length) {
      lines.push(
        '',
        '<details><summary>Updater log excerpt</summary>',
        '',
        '```text',
        ...r.updaterLogExcerpt,
        '```',
        '</details>'
      )
    }
    lines.push('')
  }
  return `${lines.join('\n')}\n`
}
