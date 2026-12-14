import { homedir } from 'node:os'
import path from 'node:path'
import { runProcess } from '@orca/process-host'
import { waitForPromiseWithSignal } from '../../concurrency/abort-signal-reason'
import { isRunnableCommandAsync } from './cli-fs-reads'
import * as shimRoots from './version-manager-shim-roots'

export {
  hasVersionManagerShimDirectory,
  NO_SHIM_AUTO_INSTALL_ENV,
  type VersionManagerKind
} from './version-manager-shim-roots'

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
  runner?: ShimProbeRunner
}

const MAX_CACHE_ENTRIES = 128
const CACHE_TTL_MS = 30_000
const FAILED_RETRY_TTL_MS = 10_000
const MAX_CONCURRENT_PROBES = 4
const MAX_OUTPUT_BYTES = 64 * 1024
const PROBE_DEADLINE_MS = 2_500

type MiseBatchValue =
  | { kind: 'names'; names: ReadonlySet<string> }
  | { kind: 'fallback-enabled' | 'use-which' | 'indeterminate' }
type ProbeCtx = {
  platform: NodeJS.Platform
  isWin: boolean
  probeEnv: NodeJS.ProcessEnv
  cwd: string
  skipLocalFs: boolean
  runner: ShimProbeRunner
}

const probeCache = shimRoots.createBoundedTtlCache<boolean | MiseBatchValue>(
  MAX_CACHE_ENTRIES,
  CACHE_TTL_MS
)
let activeProbes = 0
const probeWaiters: (() => void)[] = []

export function clearVersionManagerShimCache(): void {
  probeCache.clear()
}

const isBadProbe = (res: Awaited<ReturnType<ShimProbeRunner>> | null): res is null =>
  !res || res.timedOut || Boolean(res.outputTruncated)
const defaultRunner: ShimProbeRunner = (spec) =>
  runProcess({ ...spec, killOnOutputLimit: true, terminationBarrier: true })

async function runBoundedProbe(
  ctx: ProbeCtx,
  program: string,
  args: readonly string[],
  deadlineMs: number
) {
  const timedOut = { code: null, stdout: '', stderr: '', timedOut: true }
  if (activeProbes >= MAX_CONCURRENT_PROBES) {
    const remaining = deadlineMs - Date.now()
    const granted =
      remaining > 0 &&
      (await new Promise<boolean>((resolve) => {
        const onGrant = () => ((clearTimeout(timer), (activeProbes += 1)), resolve(true))
        const timer = setTimeout(() => {
          const idx = probeWaiters.indexOf(onGrant)
          if (idx !== -1) {
            probeWaiters.splice(idx, 1)
          }
          resolve(false)
        }, remaining)
        timer.unref?.()
        probeWaiters.push(onGrant)
      }))
    if (!granted) {
      return timedOut
    }
  } else {
    activeProbes += 1
  }
  try {
    const timeoutMs = deadlineMs - Date.now()
    return timeoutMs <= 0
      ? timedOut
      : await ctx.runner({
          program,
          args,
          cwd: ctx.cwd,
          env: ctx.probeEnv,
          timeoutMs,
          maxOutputBytes: MAX_OUTPUT_BYTES
        })
  } catch {
    return null
  } finally {
    activeProbes = Math.max(0, activeProbes - 1)
    probeWaiters.shift()?.()
  }
}

async function probeMiseBatch(
  program: string,
  ctx: ProbeCtx
): Promise<{ value: MiseBatchValue; ttlMs: number }> {
  const deadlineMs = Date.now() + PROBE_DEADLINE_MS
  const indet = { value: { kind: 'indeterminate' as const }, ttlMs: FAILED_RETRY_TTL_MS }
  const [binRes, fbRes] = await Promise.all([
    runBoundedProbe(ctx, program, ['bin-paths', '--bin-names'], deadlineMs),
    runBoundedProbe(ctx, program, ['settings', 'get', 'shims.fallback_to_installed'], deadlineMs)
  ])
  if (isBadProbe(fbRes) || isBadProbe(binRes)) {
    return indet
  }
  if (fbRes.code === 0 && shimRoots.isTruthyEnvFlag(fbRes.stdout)) {
    return { value: { kind: 'fallback-enabled' }, ttlMs: CACHE_TTL_MS }
  }
  if (
    fbRes.code !== 0 &&
    !/unknown setting|not found|invalid setting|no such setting|invalid key/i.test(
      `${fbRes.stdout}\n${fbRes.stderr}`
    )
  ) {
    return indet
  }
  if (binRes.code === 0) {
    const names = new Set<string>()
    for (const raw of shimRoots.nonEmptyLines(binRes.stdout)) {
      const stripped = shimRoots.stripRecognizedExecutableSuffix(raw, ctx.isWin, ctx.probeEnv)
      names
        .add(ctx.isWin ? stripped.toLowerCase() : stripped)
        .add(ctx.isWin ? raw.toLowerCase() : raw)
    }
    return { value: { kind: 'names', names }, ttlMs: CACHE_TTL_MS }
  }
  if (
    !/unexpected argument|unknown option|unknown flag|unrecognized/i.test(
      `${binRes.stdout}\n${binRes.stderr}`
    )
  ) {
    return indet
  }
  const plainRes = ctx.skipLocalFs
    ? null
    : await runBoundedProbe(ctx, program, ['bin-paths'], deadlineMs)
  if (!ctx.skipLocalFs && isBadProbe(plainRes)) {
    return indet
  }
  if (!plainRes || plainRes.code !== 0) {
    return { value: { kind: 'use-which' }, ttlMs: CACHE_TTL_MS }
  }
  const names = await shimRoots.collectRunnableNamesInDirs(
    shimRoots.nonEmptyLines(plainRes.stdout),
    ctx.platform,
    ctx.probeEnv
  )
  return { value: { kind: 'names', names }, ttlMs: CACHE_TTL_MS }
}

export async function checkActiveAgentCommand(
  command: string,
  env: NodeJS.ProcessEnv | undefined,
  getCwd: (() => Promise<string> | string) | undefined,
  signal?: AbortSignal
): Promise<boolean> {
  if (!path.isAbsolute(command)) {
    return true
  }
  const cwd = (await waitForPromiseWithSignal(Promise.resolve(getCwd?.()), signal)) ?? homedir()
  return isActiveVersionManagerShimCandidate(command, { env, cwd, signal })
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
  const home =
    options.homePath ??
    shimRoots.readEnvValue(env, 'HOME', isWin) ??
    (isWin ? shimRoots.readEnvValue(env, 'USERPROFILE', true) : undefined) ??
    (options.skipLocalFsInspection ? '' : homedir())
  const roots =
    candidatePath && api.isAbsolute(candidatePath)
      ? shimRoots.getVersionManagerShimRoots(platform, env, home)
      : []
  const root = roots.find(
    (r) => r.key === shimRoots.normalizeShimDir(api.dirname(candidatePath), isWin)
  )
  const cmd = root
    ? shimRoots.stripRecognizedExecutableSuffix(api.basename(candidatePath), isWin, env)
    : ''
  if (
    !root ||
    !cmd ||
    cmd === '.' ||
    cmd === '..' ||
    !shimRoots.SAFE_BASENAME_RE.test(cmd) ||
    (root.manager === 'volta' && shimRoots.VOLTA_OWN_BINS.has(cmd.toLowerCase()))
  ) {
    return true
  }
  const skipLocalFs = options.skipLocalFsInspection === true
  const inspected = skipLocalFs
    ? { confirmed: root.manager !== 'proto' }
    : await waitForPromiseWithSignal(
        shimRoots.inspectLocalVersionManagerShim(candidatePath, root, platform, env),
        options.signal
      )
  if (
    !inspected.confirmed ||
    (root.manager === 'mise' &&
      shimRoots.isTruthyEnvFlag(
        shimRoots.readEnvValue(env, 'MISE_SHIMS_FALLBACK_TO_INSTALLED', isWin)
      ))
  ) {
    return true
  }
  const managerProgram = skipLocalFs
    ? root.manager
    : await waitForPromiseWithSignal(
        shimRoots.resolveVersionManagerExecutable(
          root.manager,
          inspected.managerExecutable,
          platform,
          env,
          home,
          new Set(roots.map((r) => r.key))
        ),
        options.signal
      )
  if (!managerProgram) {
    return true
  }
  const ctx: ProbeCtx = {
    platform,
    isWin,
    probeEnv: { ...env, ...shimRoots.NO_SHIM_AUTO_INSTALL_ENV },
    cwd: options.cwd ?? (home || (isWin ? 'C:\\' : '/')),
    skipLocalFs,
    runner: options.runner ?? defaultRunner
  }
  const baseKey = `${options.hostKey ?? 'local'}\0${root.manager}\0${root.key}\0${shimRoots.normalizeShimDir(ctx.cwd, isWin)}\0${shimRoots.computeShimEnvDigest(env, isWin)}`
  if (root.manager === 'mise') {
    const batch = await waitForPromiseWithSignal(
      probeCache.getOrCompute(baseKey, () => probeMiseBatch(managerProgram, ctx)),
      options.signal
    )
    if (batch.kind === 'names') {
      return batch.names.has(isWin ? cmd.toLowerCase() : cmd)
    }
    if (batch.kind !== 'use-which') {
      return true
    }
  }
  const target = root.manager === 'proto' ? inspected.protoToolId! : cmd
  return waitForPromiseWithSignal(
    probeCache.getOrCompute(`${baseKey}\0${isWin ? target.toLowerCase() : target}`, async () => {
      const res = await runBoundedProbe(
        ctx,
        managerProgram,
        [root.manager === 'proto' ? 'bin' : 'which', target],
        Date.now() + PROBE_DEADLINE_MS
      )
      if (isBadProbe(res)) {
        return { value: true, ttlMs: FAILED_RETRY_TTL_MS }
      }
      if (res.code === 0) {
        const resolved = shimRoots.nonEmptyLines(res.stdout)[0]
        const ok =
          resolved && root.manager === 'proto' && !skipLocalFs
            ? await isRunnableCommandAsync(platform, resolved)
            : true
        return { value: ok, ttlMs: resolved ? CACHE_TTL_MS : FAILED_RETRY_TTL_MS }
      }
      const inactive = shimRoots.DEFINITIVE_INACTIVE_RE[root.manager].test(
        `${res.stdout}\n${res.stderr}`
      )
      return { value: !inactive, ttlMs: inactive ? CACHE_TTL_MS : FAILED_RETRY_TTL_MS }
    }),
    options.signal
  )
}
