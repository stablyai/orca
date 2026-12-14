// CLI entry for the real packaged Windows signing-bridge E2E update test suite.

import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { startControlledFeedProxy } from './cert-and-proxy.mjs'
import { runOneHopCases } from './onehop-cases.mjs'
import { runOneHopScreenshotCase } from './onehop-screenshot-case.mjs'
import { runPartACases } from './part-a-cases.mjs'
import { runPartBCases } from './part-b-cases.mjs'
import { renderMarkdownReport } from './scenario-runner.mjs'

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..')

const EXPECTED_CASE_COUNTS = {
  'x64:part-a': 15,
  'arm64:part-a': 11,
  'x64:part-b': 5,
  'x64:all': 20,
  'x64:onehop': 7,
  'arm64:onehop': 7,
  'x64:onehop-shots': 1
}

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

/**
 * GitHub's windows-11-arm runner image prepends `C:\\Modules\az_*` (100+ Azure PowerShell modules)
 * ahead of `C:\Windows\system32\WindowsPowerShell\v1.0\Modules` in HKLM PSModulePath. When
 * electron-updater 6.8.12 runs `set "PSModulePath=" & chcp 65001 >NUL & powershell.exe`, PowerShell
 * 5.1 rebuilds PSModulePath from HKLM and takes 22-31s scanning az_*, exceeding both electron-updater
 * timeouts (20s/10s) and triggering its fail-open skip. Normalize HKLM PSModulePath on disposable
 * GitHub Actions runners so System32 comes first (standard desktop order), and assert the exact
 * electron-updater verifier probe completes in <8s before running any test case.
 */
function prepareCiRunnerVerifierEnvironment() {
  const notes = []
  if (process.env.GITHUB_ACTIONS !== 'true' || process.platform !== 'win32') {
    return notes
  }
  const orig = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-Command', '[Environment]::GetEnvironmentVariable("PSModulePath","Machine")'],
    { encoding: 'utf8', timeout: 10_000 }
  ).trim()
  const entries = orig
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
  const sysIdx = entries.findIndex((e) => /WindowsPowerShell\\v1\.0\\Modules$/i.test(e))
  const azBeforeSys = entries.some(
    (e, idx) => /\\Modules\\az_/i.test(e) && (sysIdx === -1 || idx < sysIdx)
  )
  if (azBeforeSys) {
    const standard = [
      'C:\\Windows\\system32\\WindowsPowerShell\\v1.0\\Modules',
      'C:\\Program Files\\WindowsPowerShell\\Modules'
    ].join(';')
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `[Environment]::SetEnvironmentVariable('PSModulePath', '${standard}', 'Machine')`
      ],
      { encoding: 'utf8', timeout: 10_000 }
    )
    const msg = `Normalized disposable CI runner HKLM PSModulePath from '${orig}' to '${standard}' (avoids GitHub windows-11-arm C:\\Modules\\az_* scan triggering electron-updater 6.8.12 20s/10s fail-open timeout).`
    console.log(`[run-suite] ${msg}`)
    notes.push(msg)
  }

  const t0 = Date.now()
  const out = execFileSync(
    'set "PSModulePath=" & chcp 65001 >NUL & powershell.exe',
    ['-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-Command', 'ConvertTo-Json test'],
    { encoding: 'utf8', shell: true, timeout: 8_000, windowsHide: true }
  ).trim()
  const elapsedMs = Date.now() - t0
  if (out !== '"test"') {
    throw new Error(
      `electron-updater PowerShell verifier preflight returned unexpected output '${out}' (${elapsedMs}ms)`
    )
  }
  const probeMsg = `electron-updater PowerShell verifier preflight OK in ${elapsedMs}ms (output=${out}).`
  console.log(`[run-suite] ${probeMsg}`)
  notes.push(probeMsg)
  return notes
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const arch = args.arch ?? (process.arch === 'arm64' ? 'arm64' : 'x64')
  const suite = args.suite ?? 'part-a'
  if (arch !== 'x64' && arch !== 'arm64') {
    throw new Error(`Unsupported --arch '${arch}'; expected 'x64' or 'arm64'`)
  }
  if (process.arch !== arch) {
    throw new Error(`Runner arch '${process.arch}' does not match requested --arch '${arch}'`)
  }
  if (!['part-a', 'part-b', 'all', 'onehop', 'onehop-shots'].includes(suite)) {
    throw new Error(
      `Unsupported --suite '${suite}'; expected 'part-a', 'part-b', 'onehop', 'onehop-shots', or 'all'`
    )
  }
  const expectedCount = EXPECTED_CASE_COUNTS[`${arch}:${suite}`]
  if (!expectedCount) {
    throw new Error(`Unsupported arch/suite combination '${arch}:${suite}'`)
  }

  const catalogPath = path.resolve(args.catalog)
  const outDir = path.resolve(
    args.out ?? path.join(REPO_ROOT, '.tmp', `win-update-e2e-results-${arch}-${suite}`)
  )
  mkdirSync(outDir, { recursive: true })

  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'))
  if (catalog.arch !== arch) {
    throw new Error(`Catalog arch '${catalog.arch}' does not match requested --arch '${arch}'`)
  }

  const runnerNotes = prepareCiRunnerVerifierEnvironment()
  const proxy = await startControlledFeedProxy({ installCa: true })
  const results = []

  try {
    if (suite === 'part-a' || suite === 'all') {
      results.push(...(await runPartACases({ arch, builds: catalog.builds, outDir, proxy })))
    }
    if (suite === 'part-b' || suite === 'all') {
      results.push(
        ...(await runPartBCases({
          arch,
          builds: catalog.builds,
          outDir,
          proxy,
          freezeHelperPath: args['freeze-helper'],
          verifySourceDir: args['verify-source-dir'],
          arm64BridgeManifestPath: args['arm64-bridge-manifest']
        }))
      )
    }
    if (suite === 'onehop') {
      results.push(
        ...(await runOneHopCases({
          arch,
          builds: catalog.builds,
          outDir,
          proxy,
          freezeHelperPath: args['freeze-helper'],
          verifySourceDir: args['verify-source-dir'],
          arm64BridgeManifestPath: args['arm64-bridge-manifest']
        }))
      )
    }
    if (suite === 'onehop-shots') {
      results.push(
        ...(await runOneHopScreenshotCase({ arch, builds: catalog.builds, outDir, proxy }))
      )
    }
  } finally {
    await proxy.close()
  }

  if (results.length !== expectedCount) {
    throw new Error(
      `Executed case count mismatch for ${arch}:${suite}: ran ${results.length}, expected ${expectedCount}`
    )
  }

  writeFileSync(
    path.join(outDir, 'results.json'),
    `${JSON.stringify({ arch, suite, expectedCount, runnerNotes, results }, null, 2)}\n`,
    'utf8'
  )
  const md = renderMarkdownReport({ arch, suite, catalog, results, runnerNotes })
  writeFileSync(path.join(outDir, 'report.md'), md, 'utf8')
  console.log(`\n${md}`)

  if (results.some((r) => r.status !== 'PASS')) {
    process.exitCode = 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  await main()
}
