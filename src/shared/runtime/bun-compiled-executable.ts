const BUN_VIRTUAL_PATH_RE = /^(?:\/\$bunfs\/|(?:\\\\\?\\)?[A-Za-z]:[\\/](?:~BUN|\$bunfs)[\\/])/i

/** True when `scriptPath` points inside Bun's virtual compiled-executable filesystem (`/$bunfs/` or `B:/~BUN/`). */
export function isBunVirtualPath(scriptPath: string | undefined): boolean {
  return typeof scriptPath === 'string' && BUN_VIRTUAL_PATH_RE.test(scriptPath)
}

declare const Bun: { main?: unknown } | undefined

export function readBunMain(): string | undefined {
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- Bun is an optional runtime global; direct comparison throws ReferenceError in Node/Electron.
  return typeof Bun !== 'undefined' && typeof Bun.main === 'string' ? Bun.main : undefined
}

/** True when running inside a `bun build --compile` standalone binary (virtual `/$bunfs/` or `B:/~BUN/` entry). */
export function isBunCompiledExecutable(scriptPath?: string): boolean {
  if (!('bun' in process.versions)) {
    return false
  }
  if (scriptPath !== undefined) {
    return isBunVirtualPath(scriptPath)
  }
  return isBunVirtualPath(process.argv[1]) || isBunVirtualPath(readBunMain())
}

declare const __ORCA_BUN_AOT__: boolean | undefined

/** True when running inside a Bun `--compile --aot` native executable (where `BUN_BE_BUN=1` is unavailable). */
export function isBunAotExecutable(): boolean {
  return isBunCompiledExecutable() && typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__
}

/**
 * True inside compiled Bun executables AND their `BUN_BE_BUN=1` child processes / worker threads
 * (where `process.argv[1]` is a real disk script path, not `/$bunfs/`, and `node-pty` is absent).
 */
export function isBunStandaloneRuntime(): boolean {
  if (isBunCompiledExecutable()) {
    return true
  }
  return 'bun' in process.versions && (process.env.BUN_BE_BUN === '1' || !process.env.VITEST)
}
