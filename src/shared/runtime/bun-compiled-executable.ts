/** True when running inside a `bun build --compile` standalone binary (virtual `/$bunfs/` entry). */
export function isBunCompiledExecutable(scriptPath = process.argv[1]): boolean {
  if (!('bun' in process.versions) || !scriptPath) {
    return false
  }
  return scriptPath.startsWith('/$bunfs/') || /^[A-Za-z]:\\~BUN\\/.test(scriptPath)
}
