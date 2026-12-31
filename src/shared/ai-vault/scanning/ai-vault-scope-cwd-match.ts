import {
  createNormalizedPathInsideOrEqualMatcher,
  normalizeRuntimePathForComparison
} from '../../file-access/cross-platform-path'
import {
  parseWslUncPath,
  toWindowsWslPath,
  wslUncDrivePathToWindows
} from '../../file-access/wsl-paths'
import type { AiVaultSession } from '../contracts/ai-vault-types'

/** Native scans can contain several WSL distros under the same execution host. */
export function sessionFileExecutionNamespace(filePath: string): string {
  const wslPath = parseWslUncPath(filePath)
  return wslPath ? `wsl:${wslPath.distro.toLowerCase()}` : 'native'
}

/** Shared membership for source admission, cached depth and displayed ownership. */
export function createAiVaultScopeCwdMatcher(
  scopePaths: readonly string[]
): (cwd: string | null | undefined, filePath?: string) => boolean {
  const matches = createNormalizedAiVaultScopeCwdMatcher(scopePaths)
  return (cwd, filePath) =>
    cwd ? matches(normalizeRuntimePathForComparison(cwd), filePath) : false
}

/** The recorded cwd, or a host-resolved alias of it, is inside the scope. */
export function aiVaultSessionInScope(
  inScope: (cwd: string | null | undefined, filePath?: string) => boolean,
  session: Pick<AiVaultSession, 'cwd' | 'cwdAliases' | 'filePath'>
): boolean {
  return (
    inScope(session.cwd, session.filePath) ||
    (session.cwdAliases?.some((alias) => inScope(alias, session.filePath)) ?? false)
  )
}

/** Pre-normalized variant for project attribution across many candidate roots. */
export function createNormalizedAiVaultScopeCwdMatcher(
  scopePaths: readonly string[]
): (normalizedCwd: string, filePath?: string) => boolean {
  const matchers = scopePaths.map((scopePath) => {
    const direct = createNormalizedPathInsideOrEqualMatcher(scopePath)
    const wsl = parseWslUncPath(scopePath)
    const linux = wsl && createNormalizedPathInsideOrEqualMatcher(wsl.linuxPath)
    const mountedDrive = wsl ? wslUncDrivePathToWindows(scopePath, wsl.distro) : null
    const mounted = mountedDrive ? createNormalizedPathInsideOrEqualMatcher(mountedDrive) : null
    return { direct, wsl, linux, mounted }
  })
  return (cwd, filePath) => {
    if (!cwd || matchers.length === 0) {
      return false
    }
    const normalized = cwd
    let namespace: string | undefined
    return matchers.some(({ direct, wsl, linux, mounted }) => {
      if (direct(normalized) || mounted?.(normalized)) {
        return true
      }
      if (!wsl || !cwd.startsWith('/') || cwd.startsWith('//')) {
        return false
      }
      // Mounted host drives are shared; Linux home paths require distro proof.
      if (mounted) {
        return mounted(normalizeRuntimePathForComparison(toWindowsWslPath(cwd, wsl.distro)))
      }
      if (!linux?.(normalized)) {
        return false
      }
      namespace ??= filePath ? sessionFileExecutionNamespace(filePath) : 'native'
      return namespace === `wsl:${wsl.distro.toLowerCase()}`
    })
  }
}

/** Translate only applicable scopes before a WSL worker loses UNC database identity. */
export function aiVaultScopePathsForWslDistro(
  scopePaths: readonly string[],
  distro: string
): string[] {
  return scopePaths.flatMap((scopePath) => {
    const wsl = parseWslUncPath(scopePath)
    if (!wsl) {
      return [scopePath]
    }
    if (/^\/mnt\/[A-Za-z](?:\/|$)/.test(wsl.linuxPath)) {
      return [scopePath]
    }
    return wsl.distro.toLowerCase() === distro.toLowerCase() ? [wsl.linuxPath] : []
  })
}
