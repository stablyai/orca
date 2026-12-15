import path from 'node:path'
import { waitForPromiseWithSignal } from '../../concurrency/abort-signal-reason'
import { isRunnableCommandAsync } from './cli-fs-reads'
import { resolveCliCommandAsync } from './node-cli-command-async-resolution'
import { pathEnvRelativeTo } from './node-cli-command-resolution'
import * as sr from './version-manager-shim-roots'
export * from './version-manager-shim-roots'
export type ShimProbeRunner = (spec: {
  program: string
  args: readonly string[]
  cwd: string
  env: NodeJS.ProcessEnv
  timeoutMs: number
  maxOutputBytes: number
}) => Promise<{
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  outputTruncated?: boolean
}>
export type VersionManagerShimCheckOptions = {
  env?: NodeJS.ProcessEnv
  cwd?: string
  platform?: NodeJS.Platform
  homePath?: string
  hostKey?: string
  signal?: AbortSignal
  skipLocalFsInspection?: boolean
  useCachedOnly?: boolean
  runner?: ShimProbeRunner
}
type MiseBatch =
  | { kind: 'names'; names: ReadonlySet<string> }
  | { kind: 'fallback' | 'use-which' | 'indet' }
type Bucket = {
  expiresAt: number
  mise?: Promise<MiseBatch>
  items: Map<string, Promise<boolean>>
  inspected: Map<string, ReturnType<typeof sr.inspectLocalVersionManagerShim>>
  managerBin?: Promise<string | null>
}
const buckets = new Map<string, Bucket>()
let active = 0
const waiters: (() => void)[] = []
// Expire rather than drop: passive (cached-only) reads keep the last verdict until a real probe replaces it.
export const clearVersionManagerShimCache = (): void => buckets.forEach((b) => (b.expiresAt = 0))
const batchRunners = new WeakSet<ShimProbeRunner>()
/** Mark a runner that answers from one shared batch, not a process, so it takes no probe slot. */
export const batchShimRunner = (runner: ShimProbeRunner) => (batchRunners.add(runner), runner)
const isBad = (res: Awaited<ReturnType<ShimProbeRunner>> | null): res is null =>
  !res || res.timedOut || Boolean(res.outputTruncated)
const defaultRunner: ShimProbeRunner = async (spec) =>
  (await import('@orca/process-host')).runProcess({
    ...spec,
    killOnOutputLimit: true,
    terminationBarrier: true
  })
async function runBoundedProbe(
  runner: ShimProbeRunner,
  spec: { program: string; args: readonly string[]; cwd: string; env: NodeJS.ProcessEnv },
  deadline: number
) {
  const timedOut = { code: null, stdout: '', stderr: '', timedOut: true }
  if (batchRunners.has(runner)) {
    return runner({ ...spec, timeoutMs: deadline - Date.now(), maxOutputBytes: 65_536 }).catch(
      () => null
    )
  }
  if (active >= 4) {
    const left = deadline - Date.now()
    const ok =
      left > 0 &&
      (await new Promise<boolean>((resolve) => {
        const grant = () => ((clearTimeout(t), (active += 1)), resolve(true))
        const t = setTimeout(() => {
          waiters.splice(waiters.indexOf(grant) >>> 0, waiters.includes(grant) ? 1 : 0)
          resolve(false)
        }, left)
        t.unref?.()
        waiters.push(grant)
      }))
    if (!ok) {
      return timedOut
    }
  } else {
    active += 1
  }
  try {
    const timeoutMs = deadline - Date.now()
    return timeoutMs <= 0 ? timedOut : await runner({ ...spec, timeoutMs, maxOutputBytes: 65_536 })
  } catch {
    return null
  } finally {
    active = Math.max(0, active - 1)
    waiters.shift()?.()
  }
}
async function probeMiseBatch(
  program: string,
  runner: ShimProbeRunner,
  opt: { platform: NodeJS.Platform; env: NodeJS.ProcessEnv; cwd: string; skipFs: boolean }
): Promise<MiseBatch> {
  const { platform, env, cwd, skipFs } = opt
  const isWin = platform === 'win32'
  const deadline = Date.now() + 2_500
  const run = (args: readonly string[]) =>
    runBoundedProbe(runner, { program, args, cwd, env }, deadline)
  const [binRes, fbRes] = await Promise.all([
    run(['bin-paths', '--bin-names']),
    run(['settings', 'get', 'shims.fallback_to_installed'])
  ])
  const unknownSet = /unknown setting|not found|invalid setting|no such setting|invalid key/i
  if (
    isBad(fbRes) ||
    isBad(binRes) ||
    (fbRes.code !== 0 && !unknownSet.test(`${fbRes.stdout}\n${fbRes.stderr}`))
  ) {
    return { kind: 'indet' }
  }
  if (fbRes.code === 0 && sr.isTruthyEnvFlag(fbRes.stdout)) {
    return { kind: 'fallback' }
  }
  if (binRes.code === 0) {
    const names = new Set<string>()
    for (const raw of sr.nonEmptyLines(binRes.stdout)) {
      const s = sr.stripExeSuffix(raw, isWin, env)
      names.add(isWin ? s.toLowerCase() : s).add(isWin ? raw.toLowerCase() : raw)
    }
    return { kind: 'names', names }
  }
  const badFlag = /unexpected argument|unknown option|unknown flag|unrecognized/i
  const plain =
    !skipFs && badFlag.test(`${binRes.stdout}\n${binRes.stderr}`) ? await run(['bin-paths']) : null
  if (!badFlag.test(`${binRes.stdout}\n${binRes.stderr}`) || (!skipFs && isBad(plain))) {
    return { kind: 'indet' }
  }
  if (!plain || plain.code !== 0) {
    return { kind: 'use-which' }
  }
  const dirs = sr.nonEmptyLines(plain.stdout)
  const names = await sr.collectRunnableNamesInDirs(dirs, platform, env)
  return names ? { kind: 'names', names } : { kind: 'indet' }
}
/** Returns false ONLY when candidatePath is a confirmed inactive version-manager shim. */
export async function isActiveVersionManagerShimCandidate(
  candidatePath: string,
  options: VersionManagerShimCheckOptions = {}
): Promise<boolean> {
  options.signal?.throwIfAborted()
  const platform = options.platform ?? process.platform
  const isWin = platform === 'win32'
  const api = isWin ? path.win32 : path.posix
  const env = options.env ?? process.env
  const home = sr.resolveShimHome(env, isWin, options.homePath, options.skipLocalFsInspection)
  if (!candidatePath || !api.isAbsolute(candidatePath)) {
    return true
  }
  const roots = sr.getVersionManagerShimRoots(platform, env, home)
  const root = roots.find((r) => r.key === sr.normalizeShimDir(api.dirname(candidatePath), isWin))
  const cmd = root ? sr.stripExeSuffix(api.basename(candidatePath), isWin, env) : ''
  const miseFb = sr.readEnvValue(env, 'MISE_SHIMS_FALLBACK_TO_INSTALLED', isWin)
  if (
    !root ||
    !cmd ||
    /^\.\.?$/.test(cmd) ||
    !sr.SAFE_BASENAME_RE.test(cmd) ||
    (root.manager === 'volta' && /^volta(?:-shim|-migrate)?$/i.test(cmd)) ||
    (root.manager === 'mise' && sr.isTruthyEnvFlag(miseFb))
  ) {
    return true
  }
  const cwd = options.cwd ?? (home || (isWin ? 'C:\\' : '/'))
  const cwdKey = sr.normalizeShimDir(cwd, isWin)
  const baseKey = `${options.hostKey ?? 'local'}\0${root.manager}\0${root.key}\0${cwdKey}\0${sr.computeShimEnvDigest(env, isWin)}`
  const cmdKey = isWin ? cmd.toLowerCase() : cmd
  const itemKey = isWin ? candidatePath.toLowerCase() : candidatePath
  let bucket = buckets.get(baseKey)
  const fresh = Boolean(bucket && bucket.expiresAt > Date.now())
  if (bucket && (fresh || options.useCachedOnly)) {
    buckets.delete(baseKey)
    buckets.set(baseKey, bucket)
    const cachedItem = bucket.items.get(itemKey)
    if (cachedItem) {
      return waitForPromiseWithSignal(cachedItem, options.signal)
    }
  }
  if (options.useCachedOnly) {
    return true
  }
  if (!bucket || !fresh) {
    buckets.delete(baseKey)
    if (buckets.size >= 128) {
      buckets.delete(buckets.keys().next().value!)
    }
    bucket = { expiresAt: Date.now() + 30_000, items: new Map(), inspected: new Map() }
    buckets.set(baseKey, bucket)
  }
  const skipFs = options.skipLocalFsInspection === true
  const inspP: Promise<sr.ShimInspection> =
    bucket.inspected.get(itemKey) ??
    (skipFs
      ? Promise.resolve({ confirmed: root.manager !== 'proto' })
      : sr.inspectLocalVersionManagerShim(candidatePath, root, isWin, env))
  bucket.inspected.set(itemKey, inspP)
  const inspected = await waitForPromiseWithSignal(inspP, options.signal)
  if (!inspected.confirmed) {
    bucket.items.set(itemKey, Promise.resolve(true))
    return true
  }
  const rootKeys = new Set(roots.map((r) => r.key))
  bucket.managerBin ??= inspected.managerExecutable
    ? Promise.resolve(inspected.managerExecutable)
    : skipFs
      ? Promise.resolve(root.manager)
      : sr.resolveVersionManagerExecutable(root.manager, platform, env, home, rootKeys)
  const mgr = await waitForPromiseWithSignal(bucket.managerBin, options.signal)
  if (!mgr) {
    return true
  }
  const probeEnv = { ...env, ...sr.NO_SHIM_AUTO_INSTALL_ENV }
  const runner = options.runner ?? defaultRunner
  if (root.manager === 'mise') {
    bucket.mise ??= probeMiseBatch(mgr, runner, { platform, env: probeEnv, cwd, skipFs })
    const batch = await waitForPromiseWithSignal(bucket.mise, options.signal)
    if (batch.kind === 'names') {
      const ok = batch.names.has(cmdKey)
      bucket.items.set(itemKey, Promise.resolve(ok))
      return ok
    }
    if (batch.kind !== 'use-which') {
      return true
    }
  }
  let itemP = bucket.items.get(itemKey)
  if (!itemP) {
    const args = root.manager === 'proto' ? ['bin', inspected.protoToolId!] : ['which', cmd]
    const spec = { program: mgr, args, cwd, env: probeEnv }
    itemP = runBoundedProbe(runner, spec, Date.now() + 2_500).then((res) => {
      if (isBad(res)) {
        return true
      }
      if (res.code === 0) {
        const out = sr.nonEmptyLines(res.stdout)[0]
        return out && root.manager === 'proto' && !skipFs
          ? isRunnableCommandAsync(platform, out)
          : true
      }
      return !sr.DEFINITIVE_INACTIVE_RE[root.manager].test(`${res.stdout}\n${res.stderr}`)
    })
    bucket.items.set(itemKey, itemP)
  }
  return waitForPromiseWithSignal(itemP, options.signal)
}

/** Validate a matched agent command; if it is an inactive shim, keep searching later PATH entries and install dirs. */
export async function resolveActiveAgentCommandCandidate(
  candidatePath: string,
  options: VersionManagerShimCheckOptions & {
    commandName?: string
    pathEnv?: string | null
    extraInstallDirs?: readonly string[]
    installDirAllowed?: (dir: string) => boolean
    allowFallbackSearch?: boolean
  } = {}
): Promise<string | null> {
  if (await isActiveVersionManagerShimCandidate(candidatePath, options)) {
    return candidatePath
  }
  if (options.allowFallbackSearch === false || options.skipLocalFsInspection) {
    return null
  }
  const platform = options.platform ?? process.platform
  const isWin = platform === 'win32'
  const api = isWin ? path.win32 : path.posix
  const env = options.env ?? process.env
  const homePath = sr.resolveShimHome(env, isWin, options.homePath, false)
  const commandName =
    options.commandName ?? sr.stripExeSuffix(api.basename(candidatePath), isWin, env)
  if (!commandName || /^\.\.?$/.test(commandName)) {
    return null
  }
  const basePath = options.pathEnv ?? sr.readEnvValue(env, 'PATH', isWin) ?? ''
  const extraDirs = (options.extraInstallDirs ?? []).filter(
    (dir) => dir && (!options.installDirAllowed || options.installDirAllowed(dir))
  )
  const pathEnv =
    extraDirs.length > 0
      ? [basePath, ...extraDirs].filter(Boolean).join(isWin ? ';' : ':')
      : basePath
  const resolved = await resolveCliCommandAsync(commandName, {
    // Resolve relative PATH entries against the launch cwd, never Orca's own cwd.
    pathEnv: options.cwd ? pathEnvRelativeTo(pathEnv, options.cwd, platform) : pathEnv,
    platform,
    ...(homePath ? { homePath } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.useCachedOnly ? { useCachedCodexAppDirs: true } : {}),
    ...(options.installDirAllowed ? { installDirAllowed: options.installDirAllowed } : {}),
    validateRunnable: async (candidate) =>
      api.isAbsolute(candidate) && (await isActiveVersionManagerShimCandidate(candidate, options))
  })
  return api.isAbsolute(resolved) ? resolved : null
}
