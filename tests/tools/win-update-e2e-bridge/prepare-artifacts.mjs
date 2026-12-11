// Prepare signed Windows test installers for the controlled E2E feed:
// verifies Authenticode signatures, regenerates .blockmap from signed bytes, updates manifest sha512/size/blockMapSize,
// and emits a normalized catalog.json for run-suite.mjs.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from 'node:fs'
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

export function inspectAuthenticode(exePath) {
  const escaped = exePath.replace(/'/g, "''")
  const cmd = [
    "$ErrorActionPreference = 'Stop'",
    `$s = Get-AuthenticodeSignature -LiteralPath '${escaped}'`,
    '[PSCustomObject]@{',
    '  Status = [string]$s.Status',
    '  StatusMessage = [string]$s.StatusMessage',
    '  Subject = if ($s.SignerCertificate) { $s.SignerCertificate.Subject } else { $null }',
    '  Thumbprint = if ($s.SignerCertificate) { $s.SignerCertificate.Thumbprint } else { $null }',
    '  TimeStamper = if ($s.TimeStamperCertificate) { $s.TimeStamperCertificate.Subject } else { $null }',
    '} | ConvertTo-Json -Compress'
  ].join('; ')
  const raw = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], {
    encoding: 'utf8'
  }).trim()
  return JSON.parse(raw)
}

function sha512Base64(filePath) {
  const hash = createHash('sha512')
  hash.update(readFileSync(filePath))
  return hash.digest('base64')
}

function sha256Hex(filePath) {
  const hash = createHash('sha256')
  hash.update(readFileSync(filePath))
  return hash.digest('hex')
}

function updateManifestMetadata(manifestPath, { sha512, size, blockMapSize }) {
  let text = readFileSync(manifestPath, 'utf8')
  text = text.replace(/^(\s*)sha512: .+$/gm, `$1sha512: ${sha512}`)
  text = text.replace(/^    size: \d+$/m, `    size: ${size}`)
  text = /^    blockMapSize: \d+$/m.test(text)
    ? text.replace(/^    blockMapSize: \d+$/m, `    blockMapSize: ${blockMapSize}`)
    : text.replace(/^(    size: \d+)$/m, `$1\n    blockMapSize: ${blockMapSize}`)
  writeFileSync(manifestPath, text, 'utf8')
}

function extractAppUpdateYml(exePath) {
  const sevenZip = 'C:\\Program Files\\7-Zip\\7z.exe'
  if (!existsSync(sevenZip)) {
    return null
  }
  try {
    return execFileSync(
      sevenZip,
      ['e', '-t7z', '-sccUTF-8', '-so', exePath, 'resources/app-update.yml'],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      }
    ).trim()
  } catch {
    return null
  }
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
      copiedManifests[name] = dst
    }
  }

  const primaryManifestPath = copiedManifests[bridgeManifest] ?? copiedManifests[legacyManifest]
  if (!primaryManifestPath) {
    throw new Error(`[prepare-artifacts] No manifest found in ${manifestDir} for ${id}`)
  }
  const parsed = parseYaml(readFileSync(primaryManifestPath, 'utf8'))
  const version = String(parsed?.version ?? '').trim()
  if (!version) {
    throw new Error(`[prepare-artifacts] Manifest ${primaryManifestPath} missing version`)
  }
  const appUpdateYml = extractAppUpdateYml(destExe)

  return {
    id,
    arch,
    version,
    tag: `v${version}`,
    exeName,
    installerPath: destExe,
    blockmapPath: destBlockmap,
    manifests: copiedManifests,
    size: exeSize,
    blockMapSize,
    sha512: exeSha512,
    sha256: exeSha256,
    signature: sig,
    appUpdateYml
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const arch = args.arch ?? (process.arch === 'arm64' ? 'arm64' : 'x64')
  const azureDir = args['azure-dir']
  const realStableDir = args['real-stable-dir']
  const signpathBridgeDir = args['signpath-bridge-dir']
  const outDir = path.resolve(args.out ?? path.join(REPO_ROOT, '.tmp', 'win-update-e2e-catalog'))
  mkdirSync(outDir, { recursive: true })

  const exeName = arch === 'arm64' ? 'orca-windows-setup-arm64.exe' : 'orca-windows-setup.exe'
  const builds = {}

  if (realStableDir) {
    const realExe = path.join(realStableDir, exeName)
    if (!existsSync(realExe)) {
      throw new Error(`Missing real stable installer: ${realExe}`)
    }
    builds['real-stable'] = prepareOneBuild({
      id: 'real-stable',
      exePath: realExe,
      manifestDir: realStableDir,
      arch,
      expectedSignerSubstr: 'CN=SignPath Foundation',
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
        regenerateBlockmap: true,
        outDir
      })
      // Map logical role names based on version ladder:
      // 1.4.300+e2etest -> bridge-old
      // 1.4.301-rc.1+e2etest -> bridge-rc
      // 1.4.301+e2etest -> bridge-new
      // 1.4.307+e2etest -> azure-latest
      if (prepared.version.startsWith('1.4.300+')) {
        builds['bridge-old'] = prepared
      } else if (prepared.version.includes('-rc.')) {
        builds['bridge-rc'] = prepared
      } else if (prepared.version.startsWith('1.4.301+')) {
        builds['bridge-new'] = prepared
      } else if (prepared.version.startsWith('1.4.307+')) {
        builds['azure-latest'] = prepared
      } else {
        builds[folderName] = prepared
      }
    }
  }

  if (signpathBridgeDir) {
    const spExe = path.join(signpathBridgeDir, exeName)
    if (!existsSync(spExe)) {
      throw new Error(`Missing SignPath bridge installer: ${spExe}`)
    }
    builds['signpath-bridge'] = prepareOneBuild({
      id: 'signpath-bridge',
      exePath: spExe,
      manifestDir: signpathBridgeDir,
      arch,
      expectedSignerSubstr: 'CN=SignPath Foundation',
      regenerateBlockmap: false,
      outDir
    })
  }

  const catalog = {
    arch,
    preparedAtUtc: new Date().toISOString(),
    builds
  }
  const catalogPath = path.join(outDir, 'catalog.json')
  writeFileSync(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8')
  console.log(
    `[prepare-artifacts] wrote ${catalogPath} with builds: ${Object.keys(builds).join(', ')}`
  )
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  await main()
}
