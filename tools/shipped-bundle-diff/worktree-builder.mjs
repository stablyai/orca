import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export const ALL_TARGETS = ['main', 'preload', 'renderer', 'web', 'orcad']

const STRIPPED_ENV_KEYS = [
  'ORCA_LAYOUT_OWNER',
  'ORCA_SIDEBAR_INPUTS',
  'ORCA_UNMINIFIED_MAIN',
  'ORCA_E2E_BUILD',
  'ORCA_CI_MAIN_SOURCEMAPS',
  'ORCA_ELECTRON_VITE_TARGET',
  'ORCA_BUILD_IDENTITY',
  'ORCA_POSTHOG_WRITE_KEY',
  'ORCA_DIAGNOSTICS_TOKEN_URL',
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR'
]

function cleanGitEnv(baseEnv = process.env) {
  const env = { ...baseEnv }
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) {
    delete env[key]
  }
  return env
}

export function createReleaseBuildEnv(baseEnv = process.env) {
  const env = { ...baseEnv }
  for (const key of STRIPPED_ENV_KEYS) {
    delete env[key]
  }
  env.NODE_ENV = 'production'
  env.ORCA_BACKGROUND_LAUNCH = '1'
  env.ORCA_BUILD_IDENTITY = 'stable'
  env.ORCA_DIAGNOSTICS_TOKEN_URL = 'https://orca.dev/diagnostics/token'
  return env
}

function runGit(repoRoot, args) {
  return execFileSync('git', args, {
    cwd: repoRoot,
    env: cleanGitEnv(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

export function resolveGitCommit(repoRoot, ref) {
  return runGit(repoRoot, ['rev-parse', '--verify', `${ref}^{commit}`])
}

function gitTreeHashOrNull(repoRoot, spec) {
  const res = spawnSync('git', ['rev-parse', '--verify', '--quiet', spec], {
    cwd: repoRoot,
    env: cleanGitEnv(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore']
  })
  return res.status === 0 ? res.stdout.trim() : null
}

function runCommandOrThrow(program, args, options) {
  const res = spawnSync(program, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: options.verbose ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
  if (res.error) {
    throw res.error
  }
  if (res.status !== 0) {
    const tail = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim().slice(-4000)
    throw new Error(`${options.label} failed (exit ${res.status ?? 'signal'}):\n${tail}`)
  }
}

/**
 * Provision an isolated node_modules in a detached worktree via pnpm's global virtual store
 * (hardlinked/symlinked from the local store in ~1-2s, never mutating the host checkout).
 */
function provisionWorktreeDependencies(repoRoot, worktreeDir, commitSha, env, verbose) {
  const offline = spawnSync(
    'pnpm',
    ['install', '--frozen-lockfile', '--ignore-scripts', '--offline'],
    {
      cwd: worktreeDir,
      env,
      stdio: verbose ? 'inherit' : ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024
    }
  )
  let depMode = 'pnpm-offline'
  if (offline.status !== 0) {
    runCommandOrThrow(
      'pnpm',
      ['install', '--frozen-lockfile', '--ignore-scripts', '--prefer-offline'],
      {
        cwd: worktreeDir,
        env,
        verbose,
        label: `pnpm install (${commitSha.slice(0, 11)})`
      }
    )
    depMode = 'pnpm-prefer-offline'
  }

  const hostHead = resolveGitCommit(repoRoot, 'HEAD')
  const sameProcessHost =
    gitTreeHashOrNull(repoRoot, `${commitSha}:src/packages/process-host`) ===
    gitTreeHashOrNull(repoRoot, `${hostHead}:src/packages/process-host`)
  const hostProcessHostDist = join(repoRoot, 'src/packages/process-host/dist')

  if (sameProcessHost && existsSync(hostProcessHostDist)) {
    cpSync(hostProcessHostDist, join(worktreeDir, 'src/packages/process-host/dist'), {
      recursive: true
    })
  } else {
    runCommandOrThrow(
      process.execPath,
      [join(worktreeDir, 'config/scripts/workspace-package-build/build-workspace-packages.mjs')],
      {
        cwd: worktreeDir,
        env,
        verbose,
        label: `build-workspace-packages (${commitSha.slice(0, 11)})`
      }
    )
  }

  return depMode
}

/** Build the shipped orcad JS bundles using the worktree's own orcad-entry-build.mjs. */
function buildOrcadBundles(worktreeDir, outDir, env, verbose) {
  const runnerScript = `
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import esbuild from 'esbuild'
import {
  buildOrcadCli,
  buildOrcadEntry,
  buildOrcadLauncher,
  ORCAD_BUNDLE_PLUGINS,
  ORCAD_CHILD_ENTRY_POINTS,
  ORCAD_COMMONJS_MODULE_OPTIONS,
  ORCAD_EXTERNAL_MODULES,
  ORCAD_SERVER_BUILD_TARGET,
  orcadChildOutputFilename
} from './config/scripts/orcad-distribution/server-bundle/orcad-entry-build.mjs'

const outDir = process.argv[1]
const root = process.cwd()
rmSync(outDir, { recursive: true, force: true })
mkdirSync(join(outDir, 'cli'), { recursive: true })

const [entryResult] = await Promise.all([
  buildOrcadEntry(join(outDir, 'orcad-server.js')),
  buildOrcadCli(join(outDir, 'cli', 'index.js')),
  ...Object.values(ORCAD_CHILD_ENTRY_POINTS).map((entryPoint) =>
    esbuild.build({
      ...ORCAD_COMMONJS_MODULE_OPTIONS,
      entryPoints: [join(root, entryPoint)],
      bundle: true,
      platform: 'node',
      target: ORCAD_SERVER_BUILD_TARGET,
      format: 'cjs',
      outfile: join(outDir, orcadChildOutputFilename(entryPoint)),
      external: ORCAD_EXTERNAL_MODULES,
      plugins: ORCAD_BUNDLE_PLUGINS,
      metafile: false,
      minify: true,
      sourcemap: false,
      define: {
        ...ORCAD_COMMONJS_MODULE_OPTIONS.define,
        'process.env.NODE_ENV': '"production"'
      },
      logLevel: 'error'
    })
  )
])
await buildOrcadLauncher(join(outDir, 'orcad.js'))
if (entryResult?.metafile) {
  writeFileSync(join(outDir, 'orcad-metafile.json'), JSON.stringify(entryResult.metafile))
}
`
  runCommandOrThrow(
    process.execPath,
    [
      '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
      '--input-type=module',
      '-e',
      runnerScript,
      outDir
    ],
    {
      cwd: worktreeDir,
      env,
      verbose,
      label: 'orcad JS bundle build'
    }
  )
}

function buildElectronViteTargets(worktreeDir, requestedTargets, env, verbose) {
  const electronTargets = requestedTargets.filter(
    (t) => t === 'main' || t === 'preload' || t === 'renderer'
  )
  if (electronTargets.length === 0) {
    return
  }
  const parallelScript = join(
    worktreeDir,
    'config/scripts/development/launch/run-electron-vite-targets-in-parallel.mjs'
  )
  const buildScript = join(
    worktreeDir,
    'config/scripts/desktop-build/execution/run-electron-vite-build.mjs'
  )
  const targetConfigPath = join(worktreeDir, 'config/electron-vite-target.config.cts')

  if (electronTargets.length === 3 && existsSync(parallelScript)) {
    runCommandOrThrow(process.execPath, [parallelScript], {
      cwd: worktreeDir,
      env,
      verbose,
      label: 'build:electron-vite:parallel'
    })
    return
  }

  if (electronTargets.length === 3 || !existsSync(targetConfigPath)) {
    runCommandOrThrow(process.execPath, [buildScript], {
      cwd: worktreeDir,
      env,
      verbose,
      label: 'build:electron-vite'
    })
    return
  }

  for (const target of electronTargets) {
    runCommandOrThrow(
      process.execPath,
      [buildScript, '--config', targetConfigPath, '--ignoreConfigWarning'],
      {
        cwd: worktreeDir,
        env: { ...env, ORCA_ELECTRON_VITE_TARGET: target },
        verbose,
        label: `build:electron-vite (${target})`
      }
    )
  }
}

function buildWebTarget(worktreeDir, env, verbose) {
  const webBuildScript = join(
    worktreeDir,
    'config/scripts/web-build/execution/run-vite-web-build.mjs'
  )
  const verifyWebScript = join(
    worktreeDir,
    'config/scripts/web-build/execution/verify-web-build.mjs'
  )
  runCommandOrThrow(process.execPath, [webBuildScript], {
    cwd: worktreeDir,
    env,
    verbose,
    label: 'build:web'
  })
  if (existsSync(verifyWebScript)) {
    runCommandOrThrow(process.execPath, [verifyWebScript], {
      cwd: worktreeDir,
      env,
      verbose,
      label: 'verify-web-build'
    })
  }
}

/**
 * Create a detached git worktree for `ref`, provision dependencies, and build all requested
 * shipped targets in production mode with exact switch-off release defines.
 */
export function buildRefInWorktree({ repoRoot, tempRoot, slotName, ref, targets, verbose, log }) {
  const commitSha = resolveGitCommit(repoRoot, ref)
  const worktreeDir = join(tempRoot, slotName)
  const startedAt = performance.now()

  log(`[${slotName}] Creating worktree for ${ref} (${commitSha.slice(0, 11)})...`)
  runGit(repoRoot, ['worktree', 'add', '--detach', worktreeDir, commitSha])

  const env = createReleaseBuildEnv()
  const depMode = provisionWorktreeDependencies(repoRoot, worktreeDir, commitSha, env, verbose)
  log(`[${slotName}] Dependencies ready (${depMode}). Building targets: ${targets.join(', ')}...`)

  const targetTimings = {}

  const electronTargets = targets.filter((t) => t === 'main' || t === 'preload' || t === 'renderer')
  if (electronTargets.length > 0) {
    const t0 = performance.now()
    buildElectronViteTargets(worktreeDir, electronTargets, env, verbose)
    targetTimings.electronViteMs = Math.round(performance.now() - t0)
  }

  if (targets.includes('web')) {
    const t0 = performance.now()
    buildWebTarget(worktreeDir, env, verbose)
    targetTimings.webMs = Math.round(performance.now() - t0)
  }

  const orcadOutDir = join(worktreeDir, 'out', 'orcad-bundle')
  let orcadServerSha256 = null
  if (targets.includes('orcad')) {
    const t0 = performance.now()
    buildOrcadBundles(worktreeDir, orcadOutDir, env, verbose)
    const serverPath = join(orcadOutDir, 'orcad-server.js')
    if (existsSync(serverPath)) {
      orcadServerSha256 = createHash('sha256').update(readFileSync(serverPath)).digest('hex')
    }
    targetTimings.orcadMs = Math.round(performance.now() - t0)
  }

  const totalMs = Math.round(performance.now() - startedAt)
  log(`[${slotName}] Built in ${(totalMs / 1000).toFixed(1)}s.`)

  return {
    ref,
    commitSha,
    worktreeDir,
    orcadServerSha256,
    targetDirs: {
      main: join(worktreeDir, 'out', 'main'),
      preload: join(worktreeDir, 'out', 'preload'),
      renderer: join(worktreeDir, 'out', 'renderer'),
      web: join(worktreeDir, 'out', 'web'),
      orcad: orcadOutDir
    },
    timings: { totalMs, ...targetTimings }
  }
}

export function createTempWorktreeRoot() {
  return mkdtempSync(join(tmpdir(), 'orca-shipped-bundle-diff-'))
}

export function cleanupWorktrees(repoRoot, tempRoot, worktreeDirs) {
  for (const dir of worktreeDirs) {
    if (!dir || !existsSync(dir)) {
      continue
    }
    try {
      // Remove symlinked node_modules before git worktree remove so git never follows it.
      const nm = join(dir, 'node_modules')
      if (existsSync(nm)) {
        rmSync(nm, { recursive: true, force: true })
      }
    } catch {
      // Best-effort cleanup before worktree removal.
    }
    spawnSync('git', ['worktree', 'remove', '--force', dir], {
      cwd: repoRoot,
      env: cleanGitEnv(),
      stdio: 'ignore'
    })
  }
  if (tempRoot && existsSync(tempRoot)) {
    rmSync(tempRoot, { recursive: true, force: true })
  }
  spawnSync('git', ['worktree', 'prune'], {
    cwd: repoRoot,
    env: cleanGitEnv(),
    stdio: 'ignore'
  })
}

export function resolvePrebuiltRef(dir, label, ref) {
  const absDir = resolve(dir)
  const orcadOutDir = existsSync(join(absDir, 'out', 'orcad-bundle'))
    ? join(absDir, 'out', 'orcad-bundle')
    : join(absDir, 'out', 'orcad')
  const serverPath = join(orcadOutDir, 'orcad-server.js')
  const orcadServerSha256 = existsSync(serverPath)
    ? createHash('sha256').update(readFileSync(serverPath)).digest('hex')
    : null
  let commitSha = null
  try {
    commitSha = runGit(absDir, ['rev-parse', 'HEAD'])
  } catch {
    commitSha = null
  }
  return {
    ref: ref ?? label,
    commitSha,
    worktreeDir: absDir,
    orcadServerSha256,
    targetDirs: {
      main: join(absDir, 'out', 'main'),
      preload: join(absDir, 'out', 'preload'),
      renderer: join(absDir, 'out', 'renderer'),
      web: join(absDir, 'out', 'web'),
      orcad: orcadOutDir
    },
    timings: { totalMs: 0 }
  }
}
