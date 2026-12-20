import { readRuntimeRpcErrorCode } from '../../remote-runtime/rpc/runtime-rpc-error-code'

export const CATALOG_GIT_MISSING = 'plugin_catalog_git_missing'
export const CATALOG_WINDOWS_GIT_MISSING = 'plugin_catalog_windows_git_missing'
export const CATALOG_WSL_UNAVAILABLE = 'plugin_catalog_wsl_unavailable'
const CATALOG_GIT_ERROR_CODES = [
  CATALOG_WSL_UNAVAILABLE,
  CATALOG_GIT_MISSING,
  CATALOG_WINDOWS_GIT_MISSING
]

/** Main's catalog Git code from a rejected refresh or a source state's error text. */
export function readCatalogGitErrorCode(error: unknown): string | null {
  return readRuntimeRpcErrorCode(error, CATALOG_GIT_ERROR_CODES)
}

export function isCatalogWslUnavailable(error: unknown): boolean {
  const code = readRuntimeRpcErrorCode(error, [
    CATALOG_WSL_UNAVAILABLE,
    'WSL_DISTRO_STOPPED',
    'WSL_DISTRO_UNVERIFIABLE'
  ])
  return (
    code === CATALOG_WSL_UNAVAILABLE ||
    code === 'WSL_DISTRO_STOPPED' ||
    code === 'WSL_DISTRO_UNVERIFIABLE'
  )
}
