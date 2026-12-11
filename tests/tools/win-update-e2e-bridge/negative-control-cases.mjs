// Negative security controls proving active Authenticode CN verification on pre-bridge, bridge,
// and Azure clients (valid-chain wrong publisher + valid SHA-512), plus active SHA-512 verification.

import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import {
  assertInstalledPublisherNames,
  cleanInstallBuild,
  clearUpdaterCache,
  closeOrcaSession,
  driveUpdaterCheck,
  driveUpdaterDownload,
  getDefaultInstallPaths,
  launchOrcaForUpdater,
  listPendingUpdaterFiles,
  readInstalledVersion,
  writeLogExcerpt
} from './app-updater-driver.mjs'
import { signWithWrongPublisherCert } from './ephemeral-ca.mjs'
import {
  assert,
  assertHopDownloadedExe,
  assertHopFetchedManifest,
  extractUpdaterLogs,
  loadManifestText,
  makeReleaseEntry,
  manifestNamesForArch,
  runCase
} from './scenario-runner.mjs'

const PUBLISHER_MISMATCH_RE =
  /not signed by the application owner|ERR_UPDATER_INVALID_SIGNATURE|Sign verification failed/i
const CHECKSUM_MISMATCH_RE = /sha512 checksum mismatch|checksum mismatch|ERR_UPDATER_CHECKSUM/i

function buildCustomManifest(templateManifest, { version, exeName, sha512, size }) {
  let yml = templateManifest
  if (version) {
    yml = yml.replace(/^version: .+$/m, `version: ${version}`)
  }
  yml = yml.replace(/^(\s*)sha512: [^\r\n]+(\r?)$/gm, `$1sha512: ${sha512}$2`)
  yml = yml.replace(/^(\s*)size: \d+(\r?)$/gm, `$1size: ${size}$2`)
  yml = yml.replace(/^(\s*)blockMapSize: \d+\r?\n?/gm, '')
  if (exeName) {
    yml = yml.replace(/^(\s*-\s*url:\s*)[^\r\n]+(\r?)$/m, `$1${exeName}$2`)
    yml = yml.replace(/^(path:\s*)[^\r\n]+(\r?)$/m, `$1${exeName}$2`)
  }
  return yml
}

async function runRefusalCase({
  fromBuild,
  targetTag,
  targetVersion,
  expectedManifestName,
  expectedExeName,
  expectedErrorRe,
  feedReleases,
  caseDir,
  proxy,
  screenshotName
}) {
  await cleanInstallBuild(fromBuild)
  assertInstalledPublisherNames(fromBuild.publisherName)
  clearUpdaterCache()
  proxy.setScenario({ releases: feedReleases })

  const session = await launchOrcaForUpdater({
    userDataDir: path.join(caseDir, 'user-data'),
    proxyUrl: proxy.proxyUrl,
    logPath: path.join(caseDir, 'main.log'),
    seedProfile: true
  })

  try {
    assert(
      session.runningVersion === fromBuild.version,
      `Expected initial version ${fromBuild.version}, got ${session.runningVersion}`
    )
    const checkRes = await driveUpdaterCheck(session.page)
    assert(
      !checkRes.timedOut && checkRes.status?.state === 'available',
      `Expected available status for ${targetVersion}, got ${JSON.stringify(checkRes)}`
    )
    assert(
      checkRes.status.version === targetVersion,
      `Expected exact offered version ${targetVersion}, got ${checkRes.status.version}`
    )

    const dlRes = await driveUpdaterDownload(session.page)
    await session.page
      .screenshot({ path: path.join(caseDir, screenshotName), fullPage: false })
      .catch(() => {})
    const logs = extractUpdaterLogs(session.logLines)
    writeLogExcerpt(path.join(caseDir, 'updater-excerpt.log'), logs)

    assert(
      !dlRes.timedOut && dlRes.status?.state === 'error',
      `Expected refusal error state, got ${JSON.stringify(dlRes)}`
    )
    const combined = `${dlRes.status?.message ?? ''}\n${logs.join('\n')}`
    assert(
      expectedErrorRe.test(combined),
      `Refusal error did not match ${expectedErrorRe}: ${combined}`
    )

    // Verify no staged update installer remains in pending/ and installed version + pin are untouched.
    const pendingFiles = listPendingUpdaterFiles()
    const stagedExes = pendingFiles.filter((f) => f.toLowerCase().endsWith('.exe'))
    assert(
      stagedExes.length === 0,
      `Refused update left staged installer(s) in pending/: ${JSON.stringify(pendingFiles)}`
    )
    const diskVer = readInstalledVersion(getDefaultInstallPaths().installDir)
    assert(
      diskVer === fromBuild.version,
      `Installed version must remain ${fromBuild.version}, got ${diskVer}`
    )
    assertInstalledPublisherNames(fromBuild.publisherName)

    const reqs = proxy.getRequests()
    assertHopFetchedManifest(reqs, {
      tag: targetTag,
      manifestName: expectedManifestName,
      requireUpdaterNoCache: true
    })
    assertHopDownloadedExe(reqs, {
      tag: targetTag,
      exeName: expectedExeName,
      minBytes: 1_000_000
    })

    return {
      fromVersion: fromBuild.version,
      toVersion: targetVersion,
      fromSigner: fromBuild.signature.Subject,
      refusedMessage: dlRes.status.message,
      pendingFilesAfterRefusal: pendingFiles,
      runningVersionAfter: diskVer,
      updaterLogExcerpt: logs.slice(-25)
    }
  } finally {
    await closeOrcaSession(session)
  }
}

export async function runNegativeControlCases({ arch, builds, outDir, proxy }) {
  const { legacy, bridge, exe } = manifestNamesForArch(arch)
  const results = []

  // Test 3a: Current real SignPath stable -> Azure-signed build served as latest*.yml: MUST REFUSE
  results.push(
    await runCase({
      id: 'test-3a-real-stable-rejects-azure',
      title: `Negative control: real stable -> Azure build via ${legacy} MUST REFUSE`,
      outDir,
      proxy,
      fn: async (caseDir) => {
        const realStable = builds['real-stable']
        const azureBuild = builds['azure-latest']
        const res = await runRefusalCase({
          fromBuild: realStable,
          targetTag: azureBuild.tag,
          targetVersion: azureBuild.version,
          expectedManifestName: legacy,
          expectedExeName: exe,
          expectedErrorRe: PUBLISHER_MISMATCH_RE,
          caseDir,
          proxy,
          screenshotName: 'publisher-mismatch-refused.png',
          feedReleases: [
            makeReleaseEntry(azureBuild, arch, { includeLegacy: true, includeBridge: true }),
            makeReleaseEntry(realStable, arch, { includeLegacy: true, includeBridge: false })
          ]
        })
        return { ...res, toSigner: azureBuild.signature.Subject }
      }
    })
  )

  // Prepare one valid-chain wrong-publisher installer (CN=Wrong Publisher E2E Test, Status=Valid)
  // chained to the runner's already-installed ephemeral test Root CA.
  const wrongPubExe = path.join(outDir, 'wrong-publisher-control', exe)
  const wrongPubSig = signWithWrongPublisherCert({
    srcExe: builds['azure-latest'].installerPath,
    destExe: wrongPubExe,
    certs: proxy.certs,
    subjectCn: 'Wrong Publisher E2E Test'
  })
  const wrongPubSize = statSync(wrongPubExe).size
  const wrongPubSha512 = createHash('sha512').update(readFileSync(wrongPubExe)).digest('base64')
  const baseTemplate = loadManifestText(builds['azure-latest'], bridge, legacy)

  // Test 3b: Bridge client -> valid-chain wrong-publisher installer (valid SHA-512): MUST REFUSE
  results.push(
    await runCase({
      id: 'test-3b-bridge-rejects-wrong-publisher',
      title: `Negative control: bridge client -> valid wrong-publisher CN via ${bridge} MUST REFUSE`,
      outDir,
      proxy,
      fn: async (caseDir) => {
        const fromBuild = builds['bridge-old']
        const targetVersion = '1.4.904+e2etest'
        const targetTag = `v${targetVersion}`
        const manifest = buildCustomManifest(baseTemplate, {
          version: targetVersion,
          exeName: exe,
          sha512: wrongPubSha512,
          size: wrongPubSize
        })
        const res = await runRefusalCase({
          fromBuild,
          targetTag,
          targetVersion,
          expectedManifestName: bridge,
          expectedExeName: exe,
          expectedErrorRe: PUBLISHER_MISMATCH_RE,
          caseDir,
          proxy,
          screenshotName: 'bridge-wrong-publisher-refused.png',
          feedReleases: [
            {
              tag: targetTag,
              version: targetVersion,
              prerelease: false,
              publishedAt: new Date(Date.now() - 10 * 24 * 3600_000).toISOString(),
              assets: {
                [exe]: { filePath: wrongPubExe },
                [bridge]: { content: manifest }
              }
            },
            makeReleaseEntry(fromBuild, arch)
          ]
        })
        return { ...res, toSigner: wrongPubSig.Subject }
      }
    })
  )

  // Test 3c: Azure client -> valid-chain wrong-publisher installer (valid SHA-512): MUST REFUSE
  results.push(
    await runCase({
      id: 'test-3c-azure-rejects-wrong-publisher',
      title: `Negative control: Azure client -> valid wrong-publisher CN via ${bridge} MUST REFUSE`,
      outDir,
      proxy,
      fn: async (caseDir) => {
        const fromBuild = builds['azure-latest']
        const targetVersion = '1.4.905+e2etest'
        const targetTag = `v${targetVersion}`
        const manifest = buildCustomManifest(baseTemplate, {
          version: targetVersion,
          exeName: exe,
          sha512: wrongPubSha512,
          size: wrongPubSize
        })
        const res = await runRefusalCase({
          fromBuild,
          targetTag,
          targetVersion,
          expectedManifestName: bridge,
          expectedExeName: exe,
          expectedErrorRe: PUBLISHER_MISMATCH_RE,
          caseDir,
          proxy,
          screenshotName: 'azure-wrong-publisher-refused.png',
          feedReleases: [
            {
              tag: targetTag,
              version: targetVersion,
              prerelease: false,
              publishedAt: new Date(Date.now() - 10 * 24 * 3600_000).toISOString(),
              assets: {
                [exe]: { filePath: wrongPubExe },
                [bridge]: { content: manifest }
              }
            },
            makeReleaseEntry(fromBuild, arch)
          ]
        })
        return { ...res, toSigner: wrongPubSig.Subject }
      }
    })
  )

  // Test 3d: Bridge client -> valid Azure signature with corrupted SHA-512: MUST REFUSE
  results.push(
    await runCase({
      id: 'test-3d-bridge-rejects-bad-checksum',
      title: `Negative control: bridge client -> corrupted SHA-512 via ${bridge} MUST REFUSE`,
      outDir,
      proxy,
      fn: async (caseDir) => {
        const fromBuild = builds['bridge-old']
        const azureBuild = builds['azure-latest']
        const badSha512 = createHash('sha512').update('corrupted-e2e-checksum').digest('base64')
        const badManifest = buildCustomManifest(baseTemplate, {
          version: azureBuild.version,
          exeName: exe,
          sha512: badSha512,
          size: azureBuild.size
        })
        const res = await runRefusalCase({
          fromBuild,
          targetTag: azureBuild.tag,
          targetVersion: azureBuild.version,
          expectedManifestName: bridge,
          expectedExeName: exe,
          expectedErrorRe: CHECKSUM_MISMATCH_RE,
          caseDir,
          proxy,
          screenshotName: 'bridge-bad-checksum-refused.png',
          feedReleases: [
            makeReleaseEntry(azureBuild, arch, {
              includeLegacy: false,
              includeBridge: true,
              includeBlockmap: false,
              bridgeManifestOverride: badManifest
            }),
            makeReleaseEntry(fromBuild, arch)
          ]
        })
        return { ...res, toSigner: azureBuild.signature.Subject }
      }
    })
  )

  return results
}
