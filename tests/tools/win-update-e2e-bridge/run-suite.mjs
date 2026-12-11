// CLI entry for the real packaged Windows signing-bridge E2E update test suite.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { startControlledFeedProxy } from './cert-and-proxy.mjs'
import { runPartACases } from './part-a-cases.mjs'
import { runPartBCases } from './part-b-cases.mjs'
import { renderMarkdownReport } from './scenario-runner.mjs'

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..')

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
  const catalogPath = path.resolve(args.catalog)
  const outDir = path.resolve(
    args.out ?? path.join(REPO_ROOT, '.tmp', `win-update-e2e-results-${arch}-${suite}`)
  )
  mkdirSync(outDir, { recursive: true })

  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'))
  const proxy = await startControlledFeedProxy({ installCa: true })
  const results = []

  try {
    if (suite === 'part-a' || suite === 'all') {
      results.push(...(await runPartACases({ arch, builds: catalog.builds, outDir, proxy })))
    }
    if (suite === 'part-b' || suite === 'all') {
      results.push(...(await runPartBCases({ arch, builds: catalog.builds, outDir, proxy })))
    }
  } finally {
    await proxy.close()
  }

  writeFileSync(
    path.join(outDir, 'results.json'),
    `${JSON.stringify({ arch, suite, results }, null, 2)}\n`,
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
