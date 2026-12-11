// Prepare signed Windows test installers for the controlled E2E feed:
// verifies Authenticode signatures + timestamps, PE architecture, installed app-update.yml publisherName pins,
// regenerates .blockmap from signed bytes with CRLF/LF-safe YAML postconditions, preflights strict semver &
// daemon protocol ordering, and emits catalog.json for run-suite.mjs.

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
import { parse as parseYaml } from 'yaml'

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

function parseSemverCore(version) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
    String(version ?? '').trim()
  )
  if (!m) {
    throw new Error(`Invalid semver version '${version}'`)
  }
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ?? '' }
}

export function compareSemver(a, b) {
  const pa = parseSemverCore(a)
  const pb = parseSemverCore(b)
  for (const k of ['major', 'minor', 'patch']) {
    if (pa[k] !== pb[k]) {
      return pa[k] - pb[k]
    }
  }
  if (pa.pre === pb.pre) {
    return 0
  }
  if (!pa.pre) {
    return 1
  }
  if (!pb.pre) {
    return -1
  }
  return pa.pre.localeCompare(pb.pre)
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
  ].join('; ')
  const raw = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], {
    encoding: 'utf8',
    env: { ...process.env, CHK_EXE: exePath }
  }).trim()
  return JSON.parse(raw)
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

function inspectInstallerPayload(exePath, expectedArch) {
  if (!existsSync(SEVEN_ZIP)) {
    throw new Error(`7-Zip not found at ${SEVEN_ZIP}`)
  }
  const tmpDir = mkdtempSync(path.join(tmpdir(), 'orca-prep-'))
  try {
    for (const inner of ['resources/app-update.yml', 'Orca.exe']) {
      execFileSync(SEVEN_ZIP, ['e', '-t7z', '-sccUTF-8', '-y', `-o${tmpDir}`, exePath, inner], {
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

function validateManifestStructure(manifestPath, { exeName, exeSha512, exeSize, blockMapSize }) {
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
  if (blockMapSize !== undefined && Number(f0.blockMapSize) !== blockMapSize) {
    throw new Error(`Manifest ${manifestPath} blockMapSize ${f0.blockMapSize} !== ${blockMapSize}`)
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

function updateManifestMetadata(manifestPath, { sha512, size, blockMapSize }) {
  let text = readFileSync(manifestPath, 'utf8')
  const shaRe = /^(\s*)sha512: [^\r\n]+(\r?)$/gm
  const sizeRe = /^(\s*)size: \d+(\r?)$/gm
  const bmRe = /^(\s*)blockMapSize: \d+(\r?)$/gm

  if ((text.match(shaRe) ?? []).length !== 2) {
    throw new Error(`Expected 2 sha512 entries in ${manifestPath}`)
  }
  if ((text.match(sizeRe) ?? []).length !== 1) {
    throw new Error(`Expected 1 size entry in ${manifestPath}`)
  }

  text = text.replace(shaRe, `$1sha512: ${sha512}$2`)
  text = text.replace(sizeRe, `$1size: ${size}$2`)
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

function prepareOneBuild({
  id,
  exePath,
  manifestDir,
  arch,
  expectedSignerSubstr,
  expectedPublishers,
  releaseTagOverride = null,
  regenerateBlockmap = true,
  outDir
}) {
  const sig = inspectAuthenticode(exePath)
  if (sig.Status !== 'Valid') {
    throw new Error(
      `[prepare-artifacts] ${id} (${exePath}) signature not Valid: ${JSON.stringify(sig)}`
    )
  }
  if (expectedSignerSubstr && !String(sig.Subject ?? '').includes(expectedSignerSubstr)) {
    throw new Error(
      `[prepare-artifacts] ${id} unexpected signer '${sig.Subject}' (expected '${expectedSignerSubstr}')`
    )
  }
  if (!sig.TimeStamper) {
    throw new Error(`[prepare-artifacts] ${id} (${exePath}) is missing a valid timestamp`)
  }

  const payload = inspectInstallerPayload(exePath, arch)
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

  const buildOut = path.join(outDir, id)
  mkdirSync(buildOut, { recursive: true })
  const destExe = path.join(buildOut, exeName)
  if (path.resolve(exePath) !== path.resolve(destExe)) {
    copyFileSync(exePath, destExe)
  }

  const destBlockmap = `${destExe}.blockmap`
  const srcBlockmap = `${exePath}.blockmap`
  if (regenerateBlockmap || !existsSync(srcBlockmap)) {
    execFileSync(process.execPath, [GENERATE_BLOCKMAP_SCRIPT, destExe, destBlockmap], {
      stdio: 'inherit'
    })
  } else if (path.resolve(srcBlockmap) !== path.resolve(destBlockmap)) {
    copyFileSync(srcBlockmap, destBlockmap)
  }

  const exeSize = statSync(destExe).size
  const blockMapSize = statSync(destBlockmap).size
  const exeSha512 = sha512Base64(destExe)
  const exeSha256 = sha256Hex(destExe)

  const copiedManifests = {}
  let validatedMeta = null
  for (const name of [legacyManifest, bridgeManifest]) {
    const src = path.join(manifestDir, name)
    if (existsSync(src)) {
      const dst = path.join(buildOut, name)
      if (path.resolve(src) !== path.resolve(dst)) {
        copyFileSync(src, dst)
      }
      if (regenerateBlockmap) {
        updateManifestMetadata(dst, { sha512: exeSha512, size: exeSize, blockMapSize })
      }
      const meta = validateManifestStructure(dst, {
        exeName,
        exeSha512,
        exeSize,
        blockMapSize: regenerateBlockmap ? blockMapSize : undefined
      })
      if (validatedMeta && meta.version !== validatedMeta.version) {
        throw new Error(
          `[prepare-artifacts] ${id} mismatched manifest versions: ${validatedMeta.version} vs ${meta.version}`
        )
      }
      validatedMeta = meta
      copiedManifests[name] = dst
    }
  }

  if (!validatedMeta) {
    throw new Error(`[prepare-artifacts] No manifest found in ${manifestDir} for ${id}`)
  }

  return {
    id,
    arch,
    peMachine: payload.peMachine,
    version: validatedMeta.version,
    tag: `v${validatedMeta.version}`,
    releaseTag: releaseTagOverride ?? `v${validatedMeta.version}`,
    daemonProtocolVersion: validatedMeta.daemonProtocolVersion,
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
    // ARM64 carry-forward: real-stable (v1.4.306 carrying 1.4.305) may equal skipper-stable (1.4.305).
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
    builds['real-stable'] = prepareOneBuild({
      id: 'real-stable',
      exePath: found[0],
      manifestDir: path.dirname(found[0]),
      arch,
      expectedSignerSubstr: 'CN=SignPath Foundation',
      expectedPublishers: LEGACY_PUBLISHERS,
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
    builds['skipper-stable'] = prepareOneBuild({
      id: 'skipper-stable',
      exePath: found[0],
      manifestDir: path.dirname(found[0]),
      arch,
      expectedSignerSubstr: 'CN=SignPath Foundation',
      expectedPublishers: LEGACY_PUBLISHERS,
      releaseTagOverride: skipperStableTag,
      regenerateBlockmap: false,
      outDir
    })
  }

  if (azureDir) {
    const installers = findSignedInstallers(azureDir, exeName)
    if (installers.length === 0) {
      throw new Error(`No ${exeName} installers found under ${azureDir}`)
    }
    for (const exePath of installers) {
      const dir = path.dirname(exePath)
      const folderName = path.basename(dir)
      const prepared = prepareOneBuild({
        id: folderName,
        exePath,
        manifestDir: dir,
        arch,
        expectedSignerSubstr: 'CN=Lovecast Inc. d/b/a Stably AI',
        expectedPublishers: BRIDGE_PUBLISHERS,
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
    // Recursively locate installer so both flat layout and nested dist/ layout work cleanly.
    const found = findSignedInstallers(signpathBridgeDir, exeName)
    if (found.length !== 1) {
      throw new Error(
        `Expected exactly 1 SignPath bridge ${exeName} under ${signpathBridgeDir}, found ${found.length}: ${found.join(', ')}`
      )
    }
    builds['signpath-bridge'] = prepareOneBuild({
      id: 'signpath-bridge',
      exePath: found[0],
      manifestDir: path.dirname(found[0]),
      arch,
      expectedSignerSubstr: 'CN=SignPath Foundation',
      expectedPublishers: BRIDGE_PUBLISHERS,
      regenerateBlockmap: false,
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
      .map(([k, b]) => `${k}=${b.version}(proto=${b.daemonProtocolVersion})`)
      .join(', ')}`
  )
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  await main()
}
