// CLI entry for the real packaged Windows signing-bridge E2E update test suite.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { startControlledFeedProxy } from './cert-and-proxy.mjs'
import { runPartACases } from './part-a-cases.mjs'
import { runPartBCases } from './part-b-cases.mjs'
import { renderMarkdownReport } from './scenario-runner.mjs'

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..')

const EXPECTED_CASE_COUNTS = {
  'x64:part-a': 15,
  'arm64:part-a': 11,
  'x64:part-b': 5,
  'x64:all': 20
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
  if (suite !== 'part-a' && suite !== 'part-b' && suite !== 'all') {
    throw new Error(`Unsupported --suite '${suite}'; expected 'part-a', 'part-b', or 'all'`)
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
    `${JSON.stringify({ arch, suite, expectedCount, results }, null, 2)}\n`,
    'utf8'
  )
  const md = renderMarkdownReport({ arch, suite, catalog, results })
  writeFileSync(path.join(outDir, 'report.md'), md, 'utf8')
  console.log(`\n${md}`)

  if (results.some((r) => r.status !== 'PASS')) {
    process.exitCode = 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  await main()
}
