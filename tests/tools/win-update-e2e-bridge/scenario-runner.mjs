// Shared scenario builders, pathname-aware proxy traffic assertions, fail-closed PR #63803
// frozen manifest invocation, and markdown report formatting for the bridge E2E suite.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parse as parseYaml } from 'yaml'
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
  seedWarmExeWithoutBlockmap,
  seedWarmUpdaterCache,
  writeLogExcerpt
} from './app-updater-driver.mjs'

export function manifestNamesForArch(arch) {
  return arch === 'arm64'
    ? {
        legacy: 'latest-arm64.yml',
        bridge: 'stable-arm64.yml',
        exe: 'orca-windows-setup-arm64.exe'
      }
    : { legacy: 'latest.yml', bridge: 'stable.yml', exe: 'orca-windows-setup.exe' }
}

export function loadManifestText(build, manifestName) {
  const targetPath = build.manifests[manifestName]
  if (!targetPath || !existsSync(targetPath)) {
    throw new Error(
      `Missing manifest '${manifestName}' for build '${build.id}' (no silent alias fallback)`
    )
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
    allowAliasSynthesis = false,
    publishedAt = new Date(Date.now() - 30 * 24 * 3600_000).toISOString(),
    prerelease = build.version.includes('-'),
    tagOverride = null,
    exeFilePathOverride = null
  } = options

  const assets = {
    [exe]: { filePath: exeFilePathOverride ?? build.installerPath }
  }
  if (includeBlockmap && build.blockmapPath && existsSync(build.blockmapPath)) {
    assets[`${exe}.blockmap`] = { filePath: build.blockmapPath }
  }
  if (includeBridge) {
    let content = bridgeManifestOverride
    if (content == null) {
      if (build.manifests[bridge]) {
        content = loadManifestText(build, bridge)
      } else if (allowAliasSynthesis) {
        content = loadManifestText(build, legacy)
      } else {
        throw new Error(`Build '${build.id}' lacks '${bridge}' and allowAliasSynthesis is false`)
      }
    }
    assets[bridge] = { content }
  }
  if (includeLegacy) {
    const content = legacyManifestOverride ?? loadManifestText(build, legacy)
    assets[legacy] = { content }
  }
  return {
    tag: tagOverride ?? build.releaseTag ?? build.tag,
    version: build.version,
    prerelease,
    publishedAt,
    assets
  }
}

/**
 * Invoke the EXACT reviewed freeze-windows-legacy-manifests.mjs from PR #63803 with complete
 * x64 + ARM64 inputs and --verify-source-dir. Fails closed (no silent fallback) and returns
 * the emitted frozen manifest bytes unchanged.
 *
 * Note: PR #63803's parseDesktopVersion() accepts release SemVer (X.Y.Z, without +e2etest build
 * metadata), so we pass the core release tag (e.g. v1.4.902 for 1.4.902+e2etest) and serve the
 * exact unmodified emitted bytes while mounting the SignPath bridge at that core tag in the feed.
 */
export function buildFrozenLegacyManifest({
  bridgeBuild,
  arm64ManifestText,
  arch,
  tempDir,
  freezeHelperPath,
  verifySourceDir
}) {
  if (!freezeHelperPath || !existsSync(freezeHelperPath)) {
    throw new Error(
      `Missing required PR #63803 freeze helper at '${freezeHelperPath}'; refusing fallback.`
    )
  }
  if (!verifySourceDir || !existsSync(verifySourceDir)) {
    throw new Error(
      `Missing --verify-source-dir '${verifySourceDir}' for freeze-windows-legacy-manifests.mjs.`
    )
  }
  if (!arm64ManifestText) {
    throw new Error('Missing complete ARM64 manifest input for freeze-windows-legacy-manifests.mjs')
  }

  const coreVersion = bridgeBuild.version.replace(/\+.*$/, '')
  const bridgeTag = `v${coreVersion}`
  const { legacy } = manifestNamesForArch(arch)
  const outDir = path.join(tempDir, 'frozen-manifests')
  const fromDir = path.join(tempDir, 'bridge-src')
  mkdirSync(outDir, { recursive: true })
  mkdirSync(fromDir, { recursive: true })

  const x64Raw = loadManifestText(bridgeBuild, 'latest.yml').replace(
    /^version: .+$/m,
    `version: ${coreVersion}`
  )
  const arm64Raw = arm64ManifestText.replace(/^version: .+$/m, `version: ${coreVersion}`)
  writeFileSync(path.join(fromDir, 'latest.yml'), x64Raw, 'utf8')
  writeFileSync(path.join(fromDir, 'latest-arm64.yml'), arm64Raw, 'utf8')

  execFileSync(
    process.execPath,
    [
      freezeHelperPath,
      '--bridge-tag',
      bridgeTag,
      '--from-dir',
      fromDir,
      '--out-dir',
      outDir,
      '--verify-source-dir',
      verifySourceDir
    ],
    { stdio: 'pipe', encoding: 'utf8' }
  )

  const frozenPath = path.join(outDir, legacy)
  if (!existsSync(frozenPath)) {
    throw new Error(`freeze-windows-legacy-manifests.mjs did not emit ${frozenPath}`)
  }
  const emitted = readFileSync(frozenPath, 'utf8')
  const parsed = parseYaml(emitted)
  if (parsed?.version !== coreVersion) {
    throw new Error(`Frozen ${legacy} version '${parsed?.version}' !== '${coreVersion}'`)
  }
  if (
    !Number.isInteger(Number(parsed?.vendor?.daemonProtocolVersion)) ||
    Number(parsed.vendor.daemonProtocolVersion) !== bridgeBuild.daemonProtocolVersion
  ) {
    throw new Error(
      `Frozen ${legacy} lost vendor.daemonProtocolVersion: got ${JSON.stringify(parsed?.vendor)}, expected ${bridgeBuild.daemonProtocolVersion}`
    )
  }
  return { frozenYaml: emitted, frozenVersion: coreVersion, frozenBridgeTag: bridgeTag }
}

function requestPathname(req) {
  if (typeof req.pathname === 'string') {
    return req.pathname
  }
  const qIdx = String(req.path ?? '').indexOf('?')
  return qIdx === -1 ? String(req.path ?? '') : String(req.path).slice(0, qIdx)
}

function requestQuery(req) {
  if (typeof req.query === 'string') {
    return req.query
  }
  const qIdx = String(req.path ?? '').indexOf('?')
  return qIdx === -1 ? '' : String(req.path).slice(qIdx)
}

export function summarizeProxyTraffic(requests) {
  const manifestGets = requests
    .filter(
      (r) => r.method === 'GET' && /\.yml$/i.test(requestPathname(r)) && r.host === 'github.com'
    )
    .map((r) => ({
      pathname: requestPathname(r),
      query: requestQuery(r),
      status: r.status,
      isUpdaterQuery: requestQuery(r).includes('noCache=')
    }))

  const manifestHeads = requests
    .filter(
      (r) => r.method === 'HEAD' && /\.yml$/i.test(requestPathname(r)) && r.host === 'github.com'
    )
    .map((r) => ({ pathname: requestPathname(r), status: r.status }))

  const blockmapGets = requests
    .filter(
      (r) =>
        r.method === 'GET' && /\.blockmap$/i.test(requestPathname(r)) && r.host === 'github.com'
    )
    .map((r) => ({ pathname: requestPathname(r), query: requestQuery(r), status: r.status }))

  const exeTransfers = requests
    .filter(
      (r) =>
        r.method === 'GET' &&
        /\.exe$/i.test(requestPathname(r)) &&
        r.host === 'objects.githubusercontent.com'
    )
    .map((r) => {
      const pn = requestPathname(r)
      const m = /^\/e2e\/([^/]+)\/(.+)$/.exec(pn)
      return {
        pathname: pn,
        tag: m ? decodeURIComponent(m[1]) : null,
        exeName: m ? decodeURIComponent(m[2]) : path.basename(pn),
        status: r.status,
        bytesSent: r.bytesSent || 0,
        range: r.range ?? null
      }
    })

  return {
    totalRequests: requests.length,
    manifestHeads,
    manifestGets,
    blockmapGets,
    exeTransfers,
    rangeRequestCount: exeTransfers.filter((r) => r.status === 206).length,
    fullRequestCount: exeTransfers.filter((r) => r.status === 200).length,
    totalExeBytes: exeTransfers.reduce((sum, r) => sum + r.bytesSent, 0)
  }
}

export function assertHopFetchedManifest(
  requests,
  { tag = null, manifestName, requireUpdaterNoCache = true }
) {
  const summary = summarizeProxyTraffic(requests)
  const expectedEncodedTag = tag ? encodeURIComponent(tag) : null
  const matching = summary.manifestGets.filter((m) => {
    const fileOk = m.pathname.endsWith(`/${manifestName}`)
    const tagOk =
      !expectedEncodedTag ||
      m.pathname.includes(`/releases/download/${expectedEncodedTag}/`) ||
      m.pathname.includes(`/releases/download/${tag}/`)
    const statusOk = m.status === 302 || m.status === 200
    const queryOk = !requireUpdaterNoCache || m.isUpdaterQuery
    return fileOk && tagOk && statusOk && queryOk
  })
  assert(
    matching.length >= 1,
    `Expected updater GET ${tag ? `${tag}/` : ''}${manifestName}${requireUpdaterNoCache ? ' (?noCache=...)' : ''}, saw ${JSON.stringify(summary.manifestGets)}`
  )
  return matching
}

export function assertHopDownloadedExe(requests, { tag, exeName, minBytes = 1 }) {
  const summary = summarizeProxyTraffic(requests)
  const matching = summary.exeTransfers.filter(
    (t) => t.tag === tag && t.exeName === exeName && (t.status === 200 || t.status === 206)
  )
  const bytes = matching.reduce((sum, t) => sum + t.bytesSent, 0)
  assert(
    matching.length >= 1 && bytes >= minBytes,
    `Expected EXE transfer from tag '${tag}' (${exeName}) >= ${minBytes}B, got ${bytes}B; all transfers=${JSON.stringify(summary.exeTransfers)}`
  )
  return { transfers: matching, bytes }
}

export function extractUpdaterLogs(logLines) {
  return logLines.filter(
    (l) => l.includes('[autoUpdater]') || l.includes('[updater]') || l.includes('ERR_UPDATER')
  )
}

/**
 * Fail closed if electron-updater silently skipped Authenticode verification (e.g. PowerShell
 * ETIMEDOUT -> "Ignoring signature validation due to unsupported powershell version").
 */
export function assertSignatureVerificationRan(logLines, contextLabel = 'update') {
  const joined = logLines.join('\n')
  if (
    /Ignoring signature validation|Cannot execute ConvertTo-Json|Cannot execute Get-AuthenticodeSignature/i.test(
      joined
    )
  ) {
    throw new Error(
      `Signature verification failed open during ${contextLabel}: electron-updater skipped signature validation! Logs:\n${logLines.slice(-15).join('\n')}`
    )
  }
  if (!/Verifying signature /i.test(joined)) {
    throw new Error(
      `Missing 'Verifying signature' log during ${contextLabel}; cannot prove Authenticode check ran. Logs:\n${logLines.slice(-15).join('\n')}`
    )
  }
  if (!/LiteralPath:|Signature validated using only CN/i.test(joined)) {
    throw new Error(
      `Missing active signature validation confirmation ('LiteralPath:' / 'Signature validated using only CN') during ${contextLabel}. Logs:\n${logLines.slice(-15).join('\n')}`
    )
  }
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
  expectedOfferedVersion = null,
  checkOptions = undefined,
  settingsOverrides = {},
  uiOverrides = {}
}) {
  await cleanInstallBuild(fromBuild)
  assertInstalledPublisherNames(fromBuild.publisherName)

  if (cacheMode === 'warm') {
    seedWarmUpdaterCache(fromBuild)
  } else if (cacheMode === 'warm-no-blockmap') {
    seedWarmExeWithoutBlockmap(fromBuild)
  } else {
    clearUpdaterCache()
  }

  proxy.setScenario({ releases: feedReleases })
  const userDataDir = resolveCaseUserDataDir(caseDir)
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
    const offeredTarget = expectedOfferedVersion ?? toBuild.version
    assert(
      !checkRes.timedOut && checkRes.status?.state === 'available',
      `Expected available status for ${offeredTarget}, got ${JSON.stringify(checkRes)}`
    )
    assert(
      checkRes.status.version === offeredTarget,
      `Expected offered version ${offeredTarget}, got ${checkRes.status.version}`
    )
    const dlRes = await driveUpdaterDownload(session.page)
    assert(
      !dlRes.timedOut && dlRes.status?.state === 'downloaded',
      `Expected downloaded status for ${toBuild.version}, got ${JSON.stringify(dlRes)}`
    )
    const preInstallLogs = extractUpdaterLogs(session.logLines)
    assertSignatureVerificationRan(preInstallLogs, `${fromBuild.version} -> ${toBuild.version}`)
    const verified = await driveQuitAndInstallAndVerify({
      session,
      expectedVersion: toBuild.version,
      expectedPublishers: toBuild.publisherName,
      userDataDir,
      markerRepoName: session.markerRepoName
    })
    const postRelaunchLogs = extractUpdaterLogs(readAppLogsFromUserData(userDataDir))
    await verified.stopRelaunched()
    writeLogExcerpt(path.join(caseDir, 'updater-excerpt.log'), [
      '=== Pre-install updater logs ===',
      ...preInstallLogs,
      '=== Post-relaunch app logs (auto-relaunched process) ===',
      ...postRelaunchLogs
    ])
    return {
      fromVersion: fromBuild.version,
      toVersion: toBuild.version,
      fromSigner: fromBuild.signature.Subject,
      toSigner: toBuild.signature.Subject,
      fromPublishers: fromBuild.publisherName,
      toPublishers: verified.installedPublishers,
      relaunchedPid: verified.relaunchedPid,
      relaunchedAliveAfter4s: verified.relaunchedAliveAfter4s,
      relaunchedGraphStatus: verified.relaunchedGraphStatus,
      runningVersionAfter: verified.runningVersion,
      updaterLogExcerpt: preInstallLogs.slice(-25)
    }
  } catch (err) {
    writeLogExcerpt(path.join(caseDir, 'updater-excerpt.log'), extractUpdaterLogs(session.logLines))
    await closeOrcaSession(session)
    throw err
  }
}

export function renderMarkdownReport({ arch, suite, catalog, results, runnerNotes = [] }) {
  const passed = results.filter((r) => r.status === 'PASS')
  const failed = results.filter((r) => r.status === 'FAIL')
  const lines = [
    `# Windows Signing Bridge E2E Update Report (${arch}, ${suite})`,
    '',
    `- **Passed**: ${passed.length}/${results.length}`,
    `- **Failed**: ${failed.length}/${results.length}`,
    `- **Runner arch**: \`${catalog.runnerArch ?? process.arch}\``,
    `- **Generated (UTC)**: ${new Date().toISOString()}`,
    ...runnerNotes.map((n) => `- **Runner note**: ${n}`),
    '',
    '## Summary',
    '',
    '| Test | Status | Duration | Notes |',
    '| --- | --- | --- | --- |'
  ]
  for (const r of results) {
    const manifestLabels = (r.proxySummary?.manifestGets ?? []).map(
      (m) => `${path.posix.basename(m.pathname)}${m.isUpdaterQuery ? '?noCache' : ''}(${m.status})`
    )
    const note =
      r.status === 'PASS'
        ? `${r.fromVersion ?? ''} -> ${r.runningVersionAfter ?? r.toVersion ?? ''} (pid=${r.relaunchedPid ?? 'n/a'}, manifests: ${manifestLabels.join(', ')})`
        : String(r.error ?? '').split('\n')[0]
    lines.push(
      `| \`${r.id}\` (${r.title}) | **${r.status}** | ${r.durationSec}s | ${note.replaceAll('|', '\\|')} |`
    )
  }
  lines.push('', '## Build Catalog', '')
  for (const [role, b] of Object.entries(catalog.builds)) {
    lines.push(
      `- \`${role}\`: version \`${b.version}\` (releaseTag \`${b.releaseTag ?? b.tag}\`, proto ${b.daemonProtocolVersion}, PE ${b.peMachine}), signer \`${b.signature?.Subject}\`, thumbprint \`${b.signature?.Thumbprint}\`, publishers \`${JSON.stringify(b.publisherName)}\`, size ${b.size} bytes`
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
      lines.push(
        `- **Auto-relaunched verification (live RPC)**: version \`${r.runningVersionAfter}\`, PID \`${r.relaunchedPid ?? 'n/a'}\`, graphStatus \`${r.relaunchedGraphStatus ?? 'n/a'}\`, aliveAfter4s=\`${r.relaunchedAliveAfter4s ?? 'n/a'}\`, installedPublishers=\`${JSON.stringify(r.toPublishers ?? [])}\``
      )
    }
    if (r.proxySummary) {
      lines.push(
        `- **Proxy traffic**: manifest GETs=${JSON.stringify(r.proxySummary.manifestGets)}, manifest HEADs=${JSON.stringify(r.proxySummary.manifestHeads)}, blockmap GETs=${JSON.stringify(r.proxySummary.blockmapGets)}, exe transfers=${JSON.stringify(r.proxySummary.exeTransfers)}, 206 ranges=${r.proxySummary.rangeRequestCount}, 200 full=${r.proxySummary.fullRequestCount}, exe bytes=${r.proxySummary.totalExeBytes}`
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
