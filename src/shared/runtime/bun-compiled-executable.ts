/** True when running inside a `bun build --compile` standalone binary (virtual `/$bunfs/` entry). */
export function isBunCompiledExecutable(scriptPath = process.argv[1]): boolean {
  if (!('bun' in process.versions) || !scriptPath) {
    return false
  }
  return scriptPath.startsWith('/$bunfs/') || /^[A-Za-z]:\\~BUN\\/.test(scriptPath)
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
