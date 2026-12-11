// Prepare signed Windows test installers for the controlled E2E feed:
// verifies exact parsed Authenticode CN + timestamps, PE architecture, installed app-update.yml pins,
// validates raw signed manifest pairs and audit digests BEFORE adding regenerated blockMapSize,
// preflights strict SemVer 2.0.0 & daemon protocol ordering, and emits catalog.json for run-suite.mjs.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import semver from 'semver'
import { parse as parseYaml } from 'yaml'
import { resolve7zaPath } from '../../../config/scripts/archives/seven-zip/resolve-7za-path.mjs'
import { parseSubjectCn } from './ephemeral-ca.mjs'

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const GENERATE_BLOCKMAP_SCRIPT = path.join(
  REPO_ROOT,
  'config',
  'scripts',
  'desktop-distribution',
  'windows',
  'generate-windows-blockmap.mjs'
)
const SEVEN_ZIP = 'C:\\Program Files\\7-Zip\\7z.exe'

export const LEGACY_PUBLISHERS = ['SignPath Foundation']
export const BRIDGE_PUBLISHERS = ['SignPath Foundation', 'Lovecast Inc. d/b/a Stably AI']
export const SIGNPATH_CN = 'SignPath Foundation'
export const AZURE_CN = 'Lovecast Inc. d/b/a Stably AI'

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i]
    if (key.startsWith('--')) {
      args[key.slice(2)] = argv[i + 1]
      i++
    }
  }
  return args
}

export function compareSemver(a, b) {
  const va = semver.valid(
    String(a ?? '')
      .trim()
      .replace(/^v/, '')
  )
  const vb = semver.valid(
    String(b ?? '')
      .trim()
      .replace(/^v/, '')
  )
  if (!va || !vb) {
    throw new Error(`Invalid SemVer 2.0.0 version comparison: '${a}' vs '${b}'`)
  }
  return semver.compare(va, vb)
}

export function inspectAuthenticode(exePath) {
  const cmd = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$s = Get-AuthenticodeSignature -LiteralPath $env:CHK_EXE',
    '[PSCustomObject]@{',
    '  Status = [string]$s.Status',
    '  StatusMessage = [string]$s.StatusMessage',
    '  Subject = if ($s.SignerCertificate) { $s.SignerCertificate.Subject } else { $null }',
    '  Thumbprint = if ($s.SignerCertificate) { $s.SignerCertificate.Thumbprint } else { $null }',
    '  TimeStamper = if ($s.TimeStamperCertificate) { $s.TimeStamperCertificate.Subject } else { $null }',
    '} | ConvertTo-Json -Compress'
  ].join('\n')
  const raw = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], {
    encoding: 'utf8',
    env: { ...process.env, PSModulePath: '', CHK_EXE: exePath }
  }).trim()
  const parsed = JSON.parse(raw)
  return { ...parsed, cn: parseSubjectCn(parsed.Subject) }
}

function sha512Base64(filePath) {
  return createHash('sha512').update(readFileSync(filePath)).digest('base64')
}

function sha256Hex(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

function readPeMachine(pePath) {
  const fd = openSync(pePath, 'r')
  try {
    const dos = Buffer.alloc(64)
    readSync(fd, dos, 0, 64, 0)
    if (dos[0] !== 0x4d || dos[1] !== 0x5a) {
      throw new Error(`${pePath} is not a PE executable (missing MZ)`)
    }
    const peOffset = dos.readUInt32LE(60)
    const coff = Buffer.alloc(6)
    readSync(fd, coff, 0, 6, peOffset)
    if (coff.toString('ascii', 0, 4) !== 'PE\0\0') {
      throw new Error(`${pePath} missing PE signature`)
    }
    return coff.readUInt16LE(4)
  } finally {
    closeSync(fd)
  }
}

async function resolveSevenZip() {
  if (existsSync(SEVEN_ZIP)) {
    return SEVEN_ZIP
  }
  return resolve7zaPath(REPO_ROOT)
}

async function inspectInstallerPayload(exePath, expectedArch) {
  const sevenZip = await resolveSevenZip()
  const tmpDir = mkdtempSync(path.join(tmpdir(), 'orca-prep-'))
  try {
    for (const inner of ['resources/app-update.yml', 'Orca.exe']) {
      execFileSync(sevenZip, ['e', '-t7z', '-sccUTF-8', '-y', `-o${tmpDir}`, exePath, inner], {
        stdio: 'pipe'
      })
    }
    const appUpdateRaw = readFileSync(path.join(tmpDir, 'app-update.yml'), 'utf8').trim()
    const appUpdate = parseYaml(appUpdateRaw)
    const machine = readPeMachine(path.join(tmpDir, 'Orca.exe'))
    const expectedMachine = expectedArch === 'arm64' ? 0xaa64 : 0x8664
    if (machine !== expectedMachine) {
      throw new Error(
        `${exePath}: Orca.exe PE machine 0x${machine.toString(16)} !== expected 0x${expectedMachine.toString(16)} (${expectedArch})`
      )
    }
    return { appUpdateRaw, appUpdate, peMachine: `0x${machine.toString(16)}` }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
}

function validateManifestStructure(
  manifestPath,
  { exeName, exeSha512, exeSize, blockMapSize, requireBlockMapSize = false }
) {
  const raw = readFileSync(manifestPath, 'utf8')
  const parsed = parseYaml(raw)
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Manifest ${manifestPath} did not parse to an object`)
  }
  if ('packages' in parsed) {
    throw new Error(`Manifest ${manifestPath} must not contain packages`)
  }
  if (!Array.isArray(parsed.files) || parsed.files.length !== 1) {
    throw new Error(
      `Manifest ${manifestPath} must contain exactly 1 files[] entry, got ${parsed.files?.length}`
    )
  }
  const f0 = parsed.files[0]
  if (f0.url !== exeName || parsed.path !== exeName) {
    throw new Error(
      `Manifest ${manifestPath} url/path mismatch: url='${f0.url}', path='${parsed.path}', expected '${exeName}'`
    )
  }
  if (f0.sha512 !== exeSha512 || parsed.sha512 !== exeSha512) {
    throw new Error(`Manifest ${manifestPath} sha512 mismatch against ${exeName} bytes`)
  }
  if (Number(f0.size) !== exeSize) {
    throw new Error(`Manifest ${manifestPath} size ${f0.size} !== ${exeSize}`)
  }
  if (requireBlockMapSize && f0.blockMapSize === undefined) {
    throw new Error(`Manifest ${manifestPath} missing required blockMapSize`)
  }
  if (blockMapSize !== undefined && (requireBlockMapSize || f0.blockMapSize !== undefined)) {
    if (Number(f0.blockMapSize) !== blockMapSize) {
      throw new Error(
        `Manifest ${manifestPath} blockMapSize ${f0.blockMapSize} !== ${blockMapSize}`
      )
    }
  }
  const version = String(parsed.version ?? '').trim()
  if (!version) {
    throw new Error(`Manifest ${manifestPath} missing version`)
  }
  const daemonProtocolVersion = Number(parsed.vendor?.daemonProtocolVersion ?? 0)
  if (!Number.isInteger(daemonProtocolVersion) || daemonProtocolVersion < 1) {
    throw new Error(
      `Manifest ${manifestPath} missing valid vendor.daemonProtocolVersion: ${JSON.stringify(parsed.vendor)}`
    )
  }
  return { version, daemonProtocolVersion, parsed }
}

/** Add ONLY blockMapSize to an already-validated signed manifest without altering sha512 or size. */
function injectBlockMapSizeOnly(manifestPath, { blockMapSize }) {
  let text = readFileSync(manifestPath, 'utf8')
  const bmRe = /^(\s*)blockMapSize: \d+(\r?)$/gm
  text = bmRe.test(text)
    ? text.replace(bmRe, `$1blockMapSize: ${blockMapSize}$2`)
    : text.replace(/^(\s*size: \d+)(\r?)$/m, `$1$2\n    blockMapSize: ${blockMapSize}$2`)
  writeFileSync(manifestPath, text, 'utf8')
}

function findSignedInstallers(rootDir, expectedExeName) {
  const found = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.isFile() && entry.name.toLowerCase() === expectedExeName.toLowerCase()) {
        found.push(full)
      }
    }
  }
  if (existsSync(rootDir)) {
    walk(rootDir)
  }
  return found.sort()
}

async function prepareOneBuild({
  id,
  exePath,
  manifestDir,
  arch,
  expectedSignerCn,
  expectedPublishers,
  requireManifestPair = false,
  requireAuditDigest = false,
  expectedAuditDigest = null,
  releaseTagOverride = null,
  regenerateBlockmap = true,
  requireManifestBlockMapSize = false,
  outDir
}) {
  const sig = inspectAuthenticode(exePath)
  if (sig.Status !== 'Valid') {
    throw new Error(
      `[prepare-artifacts] ${id} (${exePath}) signature not Valid: ${JSON.stringify(sig)}`
    )
  }
  if (expectedSignerCn && sig.cn !== expectedSignerCn) {
    throw new Error(
      `[prepare-artifacts] ${id} exact signer CN mismatch: got '${sig.cn}' (Subject='${sig.Subject}'), expected '${expectedSignerCn}'`
    )
  }
  if (!sig.TimeStamper) {
    throw new Error(`[prepare-artifacts] ${id} (${exePath}) is missing a valid timestamp`)
  }

  const payload = await inspectInstallerPayload(exePath, arch)
  const actualPublishers = Array.isArray(payload.appUpdate?.publisherName)
    ? payload.appUpdate.publisherName
    : payload.appUpdate?.publisherName
      ? [payload.appUpdate.publisherName]
      : []
  if (
    expectedPublishers &&
    JSON.stringify(actualPublishers) !== JSON.stringify(expectedPublishers)
  ) {
    throw new Error(
      `[prepare-artifacts] ${id} app-update.yml publisherName mismatch: got ${JSON.stringify(actualPublishers)}, expected ${JSON.stringify(expectedPublishers)}`
    )
  }

  const exeName = arch === 'arm64' ? 'orca-windows-setup-arm64.exe' : 'orca-windows-setup.exe'
  const legacyManifest = arch === 'arm64' ? 'latest-arm64.yml' : 'latest.yml'
  const bridgeManifest = arch === 'arm64' ? 'stable-arm64.yml' : 'stable.yml'

  const exeSize = statSync(exePath).size
  const exeSha512 = sha512Base64(exePath)
  const exeSha256 = sha256Hex(exePath)

  // Verify audit digests unconditionally for all signed test artifacts BEFORE copying or regenerating anything.
  if (requireAuditDigest) {
    if (!expectedAuditDigest || typeof expectedAuditDigest !== 'object') {
      throw new Error(`[prepare-artifacts] ${id} missing required audit digest record`)
    }
    if (
      typeof expectedAuditDigest.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/i.test(expectedAuditDigest.sha256)
    ) {
      throw new Error(`[prepare-artifacts] ${id} audit record missing valid 64-hex sha256`)
    }
    if (expectedAuditDigest.sha256.toLowerCase() !== exeSha256) {
      throw new Error(
        `[prepare-artifacts] ${id} signed EXE sha256 ${exeSha256} !== audit ${expectedAuditDigest.sha256}`
      )
    }
    if (typeof expectedAuditDigest.sha512 !== 'string' || expectedAuditDigest.sha512.length < 64) {
      throw new Error(`[prepare-artifacts] ${id} audit record missing valid sha512`)
    }
    if (expectedAuditDigest.sha512 !== exeSha512) {
      throw new Error(`[prepare-artifacts] ${id} signed EXE sha512 mismatch against audit record`)
    }
    if (!Number.isInteger(expectedAuditDigest.size) || expectedAuditDigest.size <= 0) {
      throw new Error(`[prepare-artifacts] ${id} audit record missing positive integer size`)
    }
    if (expectedAuditDigest.size !== exeSize) {
      throw new Error(
        `[prepare-artifacts] ${id} signed EXE size ${exeSize} !== audit ${expectedAuditDigest.size}`
      )
    }
  }

  // Validate RAW signed manifest(s) BEFORE any blockmap regeneration or copy.
  const requiredNames = requireManifestPair ? [legacyManifest, bridgeManifest] : [legacyManifest]
  const rawSources = {}
  let validatedRaw = null
  for (const name of [legacyManifest, bridgeManifest]) {
    const src = path.join(manifestDir, name)
    if (!existsSync(src)) {
      if (requiredNames.includes(name)) {
        throw new Error(
          `[prepare-artifacts] ${id} missing required raw signed manifest ${name} in ${manifestDir}`
        )
      }
      continue
    }
    const meta = validateManifestStructure(src, { exeName, exeSha512, exeSize })
    if (
      validatedRaw &&
      (meta.version !== validatedRaw.version ||
        meta.daemonProtocolVersion !== validatedRaw.daemonProtocolVersion)
    ) {
      throw new Error(
        `[prepare-artifacts] ${id} raw manifest pair mismatch between ${legacyManifest} and ${bridgeManifest}`
      )
    }
    validatedRaw = meta
    rawSources[name] = src
  }
  if (!validatedRaw) {
    throw new Error(`[prepare-artifacts] No manifest found in ${manifestDir} for ${id}`)
  }

  const buildOut = path.join(outDir, id)
  mkdirSync(buildOut, { recursive: true })
  const destExe = path.join(buildOut, exeName)
  if (path.resolve(exePath) !== path.resolve(destExe)) {
    copyFileSync(exePath, destExe)
  }

  const destBlockmap = `${destExe}.blockmap`
  const srcBlockmap = `${exePath}.blockmap`
  if (regenerateBlockmap) {
    execFileSync(process.execPath, [GENERATE_BLOCKMAP_SCRIPT, destExe, destBlockmap], {
      stdio: 'inherit'
    })
  } else {
    if (!existsSync(srcBlockmap)) {
      throw new Error(
        `[prepare-artifacts] ${id} missing required raw blockmap ${srcBlockmap} (refusing to synthesize)`
      )
    }
    if (path.resolve(srcBlockmap) !== path.resolve(destBlockmap)) {
      copyFileSync(srcBlockmap, destBlockmap)
    }
  }
  const blockMapSize = statSync(destBlockmap).size
  if (blockMapSize <= 0) {
    throw new Error(`[prepare-artifacts] ${id} blockmap ${destBlockmap} is empty`)
  }

  const copiedManifests = {}
  for (const [name, src] of Object.entries(rawSources)) {
    const dst = path.join(buildOut, name)
    if (path.resolve(src) !== path.resolve(dst)) {
      copyFileSync(src, dst)
    }
    if (regenerateBlockmap) {
      injectBlockMapSizeOnly(dst, { blockMapSize })
    }
    // Re-validate post-copy/post-injection to prove sha512, size, and blockMapSize match exact bytes.
    validateManifestStructure(dst, {
      exeName,
      exeSha512,
      exeSize,
      blockMapSize,
      requireBlockMapSize: regenerateBlockmap || requireManifestBlockMapSize
    })
    copiedManifests[name] = dst
  }

  return {
    id,
    arch,
    peMachine: payload.peMachine,
    version: validatedRaw.version,
    tag: `v${validatedRaw.version}`,
    releaseTag: releaseTagOverride ?? `v${validatedRaw.version}`,
    daemonProtocolVersion: validatedRaw.daemonProtocolVersion,
    exeName,
    installerPath: destExe,
    blockmapPath: destBlockmap,
    manifests: copiedManifests,
    size: exeSize,
    blockMapSize,
    sha512: exeSha512,
    sha256: exeSha256,
    signature: sig,
    publisherName: actualPublishers,
    appUpdateYml: payload.appUpdateRaw
  }
}

function preflightOrderingAndProtocol(builds) {
  const orderedRoles = [
    'skipper-stable',
    'real-stable',
    'bridge-old',
    'bridge-rc',
    'bridge-new',
    'signpath-bridge',
    'azure-latest'
  ].filter((r) => Boolean(builds[r]))

  for (let i = 1; i < orderedRoles.length; i++) {
    const prev = builds[orderedRoles[i - 1]]
    const cur = builds[orderedRoles[i]]
    const allowEqual = orderedRoles[i - 1] === 'skipper-stable' && orderedRoles[i] === 'real-stable'
    const cmp = compareSemver(cur.version, prev.version)
    if (allowEqual ? cmp < 0 : cmp <= 0) {
      throw new Error(
        `[prepare-artifacts] Version ordering violation: ${orderedRoles[i - 1]} (${prev.version}) must be ${allowEqual ? '<=' : '<'} ${orderedRoles[i]} (${cur.version})`
      )
    }
    if (cur.daemonProtocolVersion < prev.daemonProtocolVersion) {
      throw new Error(
        `[prepare-artifacts] Protocol downgrade violation: ${orderedRoles[i]} (${cur.daemonProtocolVersion}) < ${orderedRoles[i - 1]} (${prev.daemonProtocolVersion})`
      )
    }
  }
}

function loadAzureAuditMap(azureDir) {
  const candidates = [
    path.join(azureDir, 'signing-audit.json'),
    path.join(path.dirname(azureDir), 'signing-audit.json')
  ]
  const auditPath = candidates.find((p) => existsSync(p))
  if (!auditPath) {
    throw new Error(`[prepare-artifacts] Missing signing-audit.json beside ${azureDir}`)
  }
  const doc = JSON.parse(readFileSync(auditPath, 'utf8'))
  const byRoleArch = new Map()
  for (const f of doc.files ?? []) {
    byRoleArch.set(`${f.arch}/${f.role}`, {
      sha256: f.postSignSha256,
      sha512: f.postSignSha512B64,
      size: f.postSignSize,
      version: f.version
    })
  }
  return byRoleArch
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const arch = args.arch ?? (process.arch === 'arm64' ? 'arm64' : 'x64')
  if (arch !== 'x64' && arch !== 'arm64') {
    throw new Error(`Unsupported --arch '${arch}'; expected x64 or arm64`)
  }
  if (process.arch !== arch) {
    throw new Error(`Runner arch '${process.arch}' does not match requested --arch '${arch}'`)
  }

  const azureDir = args['azure-dir']
  const realStableDir = args['real-stable-dir']
  const realStableTag = args['real-stable-tag'] ?? null
  const skipperStableDir = args['skipper-stable-dir']
  const skipperStableTag = args['skipper-stable-tag'] ?? null
  const signpathBridgeDir = args['signpath-bridge-dir']
  const outDir = path.resolve(args.out ?? path.join(REPO_ROOT, '.tmp', 'win-update-e2e-catalog'))
  mkdirSync(outDir, { recursive: true })

  const exeName = arch === 'arm64' ? 'orca-windows-setup-arm64.exe' : 'orca-windows-setup.exe'
  const builds = {}

  if (realStableDir) {
    const found = findSignedInstallers(realStableDir, exeName)
    if (found.length !== 1) {
      throw new Error(`Expected 1 ${exeName} under ${realStableDir}, found ${found.length}`)
    }
    builds['real-stable'] = await prepareOneBuild({
      id: 'real-stable',
      exePath: found[0],
      manifestDir: path.dirname(found[0]),
      arch,
      expectedSignerCn: SIGNPATH_CN,
      expectedPublishers: LEGACY_PUBLISHERS,
      requireManifestPair: false,
      releaseTagOverride: realStableTag,
      regenerateBlockmap: false,
      outDir
    })
  }

  if (skipperStableDir) {
    const found = findSignedInstallers(skipperStableDir, exeName)
    if (found.length !== 1) {
      throw new Error(`Expected 1 ${exeName} under ${skipperStableDir}, found ${found.length}`)
    }
    builds['skipper-stable'] = await prepareOneBuild({
      id: 'skipper-stable',
      exePath: found[0],
      manifestDir: path.dirname(found[0]),
      arch,
      expectedSignerCn: SIGNPATH_CN,
      expectedPublishers: LEGACY_PUBLISHERS,
      requireManifestPair: false,
      releaseTagOverride: skipperStableTag,
      regenerateBlockmap: false,
      outDir
    })
  }

  if (azureDir) {
    const auditMap = loadAzureAuditMap(azureDir)
    const installers = findSignedInstallers(azureDir, exeName)
    if (installers.length === 0) {
      throw new Error(`No ${exeName} installers found under ${azureDir}`)
    }
    for (const exePath of installers) {
      const dir = path.dirname(exePath)
      const folderName = path.basename(dir)
      const expectedAuditDigest = auditMap.get(`${arch}/${folderName}`)
      if (!expectedAuditDigest) {
        throw new Error(
          `[prepare-artifacts] No signing-audit.json record for ${arch}/${folderName}`
        )
      }
      const prepared = await prepareOneBuild({
        id: folderName,
        exePath,
        manifestDir: dir,
        arch,
        expectedSignerCn: AZURE_CN,
        expectedPublishers: BRIDGE_PUBLISHERS,
        requireManifestPair: true,
        requireAuditDigest: true,
        expectedAuditDigest,
        regenerateBlockmap: true,
        outDir
      })
      if (prepared.version === '1.4.900+e2etest') {
        builds['bridge-old'] = prepared
      } else if (prepared.version === '1.4.901-rc.1+e2etest') {
        builds['bridge-rc'] = prepared
      } else if (prepared.version === '1.4.901+e2etest') {
        builds['bridge-new'] = prepared
      } else if (prepared.version === '1.4.903+e2etest') {
        builds['azure-latest'] = prepared
      } else {
        throw new Error(
          `[prepare-artifacts] Unexpected Azure e2etest build version '${prepared.version}' in ${exePath}`
        )
      }
    }
  }

  if (signpathBridgeDir) {
    const auditPath = path.join(signpathBridgeDir, 'rehearsal-audit.json')
    if (!existsSync(auditPath)) {
      throw new Error(`[prepare-artifacts] Missing rehearsal-audit.json in ${signpathBridgeDir}`)
    }
    const audit = JSON.parse(readFileSync(auditPath, 'utf8'))
    const found = findSignedInstallers(signpathBridgeDir, exeName)
    if (found.length !== 1) {
      throw new Error(
        `Expected exactly 1 SignPath bridge ${exeName} under ${signpathBridgeDir}, found ${found.length}: ${found.join(', ')}`
      )
    }
    builds['signpath-bridge'] = await prepareOneBuild({
      id: 'signpath-bridge',
      exePath: found[0],
      manifestDir: path.dirname(found[0]),
      arch,
      expectedSignerCn: SIGNPATH_CN,
      expectedPublishers: BRIDGE_PUBLISHERS,
      requireManifestPair: true,
      requireAuditDigest: true,
      expectedAuditDigest: {
        sha256: audit.installerSha256,
        sha512: audit.installerSha512,
        size: audit.installerSize
      },
      regenerateBlockmap: false,
      requireManifestBlockMapSize: true,
      outDir
    })
  }

  preflightOrderingAndProtocol(builds)

  const catalog = {
    arch,
    runnerArch: process.arch,
    preparedAtUtc: new Date().toISOString(),
    builds
  }
  const catalogPath = path.join(outDir, 'catalog.json')
  writeFileSync(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8')
  console.log(
    `[prepare-artifacts] wrote ${catalogPath} with builds: ${Object.entries(builds)
      .map(([k, b]) => `${k}=${b.version}(proto=${b.daemonProtocolVersion},cn=${b.signature.cn})`)
      .join(', ')}`
  )
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  await main()
}
