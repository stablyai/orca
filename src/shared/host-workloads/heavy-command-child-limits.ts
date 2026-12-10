import { heavyCommandBasename, heavyCommandTarget } from './heavy-command-classification'
import type { HeavyCommandPolicy } from './heavy-command-types'
import { overlayEnvironmentVariables } from '../shell/launch/environment-overlay'

export function heavyCommandChildLimits(
  program: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  policy: HeavyCommandPolicy,
  platform: NodeJS.Platform = process.platform
): { args: string[]; env: NodeJS.ProcessEnv } {
  const overrides: NodeJS.ProcessEnv = {}
  for (const name of [
    'NODE_OPTIONS',
    'PYTEST_XDIST_AUTO_NUM_WORKERS',
    'CARGO_BUILD_JOBS',
    'CMAKE_BUILD_PARALLEL_LEVEL',
    'MAKEFLAGS'
  ]) {
    const key =
      platform === 'win32'
        ? Object.keys(env)
            .sort()
            .find((key) => key.toUpperCase() === name)
        : name
    overrides[name] = key ? env[key] : undefined
  }
  const next = overlayEnvironmentVariables(env, overrides, platform)
  const argv = [...args]
  const executable = heavyCommandBasename(program)
  const target = heavyCommandTarget(program, args)
  const targetExecutable = target ? heavyCommandBasename(target.program) : executable
  const separator = args.indexOf('--', target?.argumentOffset ?? 0)
  const targetArgs =
    target?.args.slice(0, !target.args.includes('--') ? undefined : target.args.indexOf('--')) ?? []
  if (
    target &&
    /^(vitest|vitest\.mjs|jest|jest\.js)$/.test(heavyCommandBasename(target.program)) &&
    !targetArgs.some(
      (arg) =>
        /^--(maxWorkers|minWorkers|runInBand|poolOptions)(=|\.|$)/.test(arg) ||
        /^-w(\d|$)/.test(arg)
    )
  ) {
    argv.splice(separator === -1 ? argv.length : separator, 0, `--maxWorkers=${policy.workerLimit}`)
  }
  next.PYTEST_XDIST_AUTO_NUM_WORKERS ??= String(policy.workerLimit)
  next.CARGO_BUILD_JOBS ??= String(policy.workerLimit)
  next.CMAKE_BUILD_PARALLEL_LEVEL ??= String(policy.workerLimit)
  next.MAKEFLAGS ??= `-j${policy.workerLimit}`
  if (
    !/(?:--max[-_]old[-_]space[-_]size)(?:=|\s)/.test(next.NODE_OPTIONS ?? '') &&
    !args.some((arg) => /^--max[-_]old[-_]space[-_]size(?:=|$)/.test(arg))
  ) {
    next.NODE_OPTIONS = [next.NODE_OPTIONS, `--max-old-space-size=${policy.nodeHeapMiB}`]
      .filter(Boolean)
      .join(' ')
  }
  if (
    (targetExecutable.startsWith('gradle') ||
      (targetExecutable === 'java' &&
        targetArgs.some((arg) => /^org\.gradle\.(?:launcher|wrapper)\./.test(arg)))) &&
    !targetArgs.some((arg) => /^--max-workers(?:=|$)/.test(arg))
  ) {
    argv.splice(
      separator === -1 ? argv.length : separator,
      0,
      `--max-workers=${policy.workerLimit}`
    )
  }
  if (targetExecutable === 'xcodebuild' && !targetArgs.includes('-jobs')) {
    argv.splice(separator === -1 ? argv.length : separator, 0, '-jobs', String(policy.workerLimit))
  }
  if (
    executable === 'pnpm' &&
    args.some((arg) => arg === '-r' || arg === '--recursive') &&
    !args.some((arg) => /^--workspace-concurrency(?:=|$)/.test(arg))
  ) {
    argv.unshift(`--workspace-concurrency=1`)
  }
  return { args: argv, env: next }
}
