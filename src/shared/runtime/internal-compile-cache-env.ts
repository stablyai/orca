export const INTERNAL_COMPILE_CACHE_SENTINEL = 'ORCA_INTERNAL_COMPILE_CACHE'

/**
 * Clears Orca-injected compile-cache env vars after Node's C++ bootstrap has already
 * activated the cache for this process, preventing grandchildren (shells, git, CLIs) from inheriting it.
 */
export function stripInternalCompileCacheEnv(env: NodeJS.ProcessEnv = process.env): void {
  if (env[INTERNAL_COMPILE_CACHE_SENTINEL] !== '1') {
    return
  }
  delete env[INTERNAL_COMPILE_CACHE_SENTINEL]
  delete env.NODE_COMPILE_CACHE
  delete env.NODE_COMPILE_CACHE_PORTABLE
}
