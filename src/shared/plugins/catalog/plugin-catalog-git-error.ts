import { readRuntimeRpcErrorCode } from '../../remote-runtime/rpc/runtime-rpc-error-code'

export const CATALOG_GIT_MISSING = 'plugin_catalog_git_missing'
export const CATALOG_WINDOWS_GIT_MISSING = 'plugin_catalog_windows_git_missing'
const CATALOG_GIT_ERROR_CODES = [CATALOG_GIT_MISSING, CATALOG_WINDOWS_GIT_MISSING]

/** Main's catalog Git code from a rejected refresh or a source state's error text. */
export function readCatalogGitErrorCode(error: unknown): string | null {
  return readRuntimeRpcErrorCode(error, CATALOG_GIT_ERROR_CODES)
}
