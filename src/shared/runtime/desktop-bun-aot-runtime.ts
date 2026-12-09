import { existsSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../app-lifecycle/app-environment'

export const ORCA_DESKTOP_BUN_AOT_RUNTIME_ENV = 'ORCA_DESKTOP_BUN_AOT_RUNTIME'

/**
 * Optional dev-only opt-in path to a compiled multi-dispatch `orca-runtime` Bun AOT binary for
 * Desktop helper processes (`daemon-entry`, `daemon-relay-entry`, `session-scanner-service-entry`,
 * `computer-sidecar`). Ignored in packaged builds or when unset/invalid.
 */
export function resolveDesktopBunAotRuntimePath(
  env: NodeJS.ProcessEnv = process.env,
  pathExists: (candidate: string) => boolean = existsSync
): string | null {
  if (hasAppEnvironment() && getAppEnvironment().isPackaged()) {
    return null
  }
  const configured = env[ORCA_DESKTOP_BUN_AOT_RUNTIME_ENV]?.trim()
  if (!configured || !isAbsolute(configured)) {
    return null
  }
  return pathExists(configured) ? configured : null
}
