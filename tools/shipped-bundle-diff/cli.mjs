#!/usr/bin/env node
// Compare shipped switch-off production bundles between two git refs.
// Usage: node tools/shipped-bundle-diff/cli.mjs <base-ref> <head-ref> [options]

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { diffTarget } from './bundle-differ.mjs'
import {
  buildJsonReport,
  formatFullDiffDocument,
  formatMarkdownSummary
} from './report-formatter.mjs'
import {
  ALL_TARGETS,
  buildRefInWorktree,
  cleanupWorktrees,
  createTempWorktreeRoot,
  resolvePrebuiltRef
} from './worktree-builder.mjs'

function printUsage() {
  console.log(`Usage: node tools/shipped-bundle-diff/cli.mjs <base-ref> <head-ref> [options]

Options:
  --targets=<csv>        Comma-separated subset of: ${ALL_TARGETS.join(',')} (default: all)
  --out-diff=<path>      Write full unified diff to file (default: .tmp/shipped-bundle-diff/bundle.diff)
  --out-summary=<path>   Write Markdown summary to file
  --out-json=<path>      Write structured JSON report to file
  --fail-on-diff         Exit with code 1 if any shipped bundle difference is detected
  --keep-worktrees       Keep temporary build worktrees on exit
  --verbose              Stream underlying build command output
  --base-dir=<dir>       Diff an already-built base directory instead of building <base-ref>
  --head-dir=<dir>       Diff an already-built head directory instead of building <head-ref>
  -h, --help             Show this help
`)
}

function parseArgs(argv) {
  const options = {
    positionals: [],
    targets: [...ALL_TARGETS],
    outDiff: null,
    outSummary: null,
    outJson: null,
    failOnDiff: false,
    keepWorktrees: false,
    verbose: false,
    baseDir: null,
    headDir: null,
    help: false
  }

  for (const arg of argv) {
    if (arg === '-h' || arg === '--help') {
      options.help = true
    } else if (arg === '--fail-on-diff') {
      options.failOnDiff = true
    } else if (arg === '--keep-worktrees') {
      options.keepWorktrees = true
    } else if (arg === '--verbose') {
      options.verbose = true
    } else if (arg.startsWith('--targets=')) {
      const parsed = arg
        .slice('--targets='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      for (const target of parsed) {
        if (!ALL_TARGETS.includes(target)) {
          throw new Error(`Unknown target "${target}". Valid targets: ${ALL_TARGETS.join(', ')}`)
        }
      }
      if (parsed.length === 0) {
        throw new Error('--targets must specify at least one target.')
      }
      options.targets = parsed
    } else if (arg.startsWith('--out-diff=')) {
      options.outDiff = resolve(arg.slice('--out-diff='.length))
    } else if (arg.startsWith('--out-summary=')) {
      options.outSummary = resolve(arg.slice('--out-summary='.length))
    } else if (arg.startsWith('--out-json=')) {
      options.outJson = resolve(arg.slice('--out-json='.length))
    } else if (arg.startsWith('--base-dir=')) {
      options.baseDir = resolve(arg.slice('--base-dir='.length))
    } else if (arg.startsWith('--head-dir=')) {
      options.headDir = resolve(arg.slice('--head-dir='.length))
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`)
    } else {
      options.positionals.push(arg)
    }
  }
  return options
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    printUsage()
    return
  }

  const repoRoot = resolve(import.meta.dirname, '../..')
  const baseRef = options.positionals[0]
  const headRef = options.positionals[1]
  if ((!baseRef && !options.baseDir) || (!headRef && !options.headDir)) {
    printUsage()
    process.exitCode = 2
    return
  }

  const diffFilePath =
    options.outDiff ?? join(repoRoot, '.tmp', 'shipped-bundle-diff', 'bundle.diff')
  const log = (msg) => console.error(msg)
  const startedAt = performance.now()

  const needsWorktrees = !options.baseDir || !options.headDir
  const tempRoot = needsWorktrees ? createTempWorktreeRoot() : null
  const createdWorktrees = []
  let cleanedUp = false

  const performCleanup = () => {
    if (cleanedUp || options.keepWorktrees || !tempRoot) {
      return
    }
    cleanedUp = true
    cleanupWorktrees(repoRoot, tempRoot, createdWorktrees)
  }

  const onSignal = (signal) => {
    performCleanup()
    process.exit(signal === 'SIGINT' ? 130 : 143)
  }
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)

  try {
    const baseBuild = options.baseDir
      ? resolvePrebuiltRef(options.baseDir, 'base', baseRef)
      : buildRefInWorktree({
          repoRoot,
          tempRoot,
          slotName: 'base',
          ref: baseRef,
          targets: options.targets,
          verbose: options.verbose,
          log
        })
    if (!options.baseDir) {
      createdWorktrees.push(baseBuild.worktreeDir)
    }

    const headBuild = options.headDir
      ? resolvePrebuiltRef(options.headDir, 'head', headRef)
      : buildRefInWorktree({
          repoRoot,
          tempRoot,
          slotName: 'head',
          ref: headRef,
          targets: options.targets,
          verbose: options.verbose,
          log
        })
    if (!options.headDir) {
      createdWorktrees.push(headBuild.worktreeDir)
    }

    const results = []
    for (const target of options.targets) {
      results.push(diffTarget({ target, baseBuild, headBuild, log }))
    }

    const totalElapsedMs = Math.round(performance.now() - startedAt)
    const markdown = formatMarkdownSummary({
      baseBuild,
      headBuild,
      results,
      diffFilePath,
      totalElapsedMs
    })
    const fullDiff = formatFullDiffDocument({ baseBuild, headBuild, results })

    mkdirSync(dirname(diffFilePath), { recursive: true })
    writeFileSync(diffFilePath, fullDiff, 'utf8')

    if (options.outSummary) {
      mkdirSync(dirname(options.outSummary), { recursive: true })
      writeFileSync(options.outSummary, markdown, 'utf8')
    }
    if (options.outJson) {
      mkdirSync(dirname(options.outJson), { recursive: true })
      writeFileSync(
        options.outJson,
        `${JSON.stringify(buildJsonReport({ baseBuild, headBuild, results, diffFilePath, totalElapsedMs }), null, 2)}\n`,
        'utf8'
      )
    }

    process.stdout.write(markdown)

    if (options.failOnDiff && results.some((r) => r.hasDiff)) {
      process.exitCode = 1
    }
  } finally {
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
    performCleanup()
  }
}

await main()
