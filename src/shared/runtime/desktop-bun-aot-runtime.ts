import { dirname, isAbsolute, join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../app-lifecycle/app-environment'

export const ORCA_APP_RESOURCES_PATH_ENV = 'ORCA_APP_RESOURCES_PATH'
export const ORCA_DESKTOP_BUN_AOT_RUNTIME_ENV = 'ORCA_DESKTOP_BUN_AOT_RUNTIME'
/** Path of a `build:desktop:bun-aot-core` binary; unpackaged apps only. */
export const ORCA_DESKTOP_BUN_AOT_CORE_RUNTIME_ENV = 'ORCA_DESKTOP_BUN_AOT_CORE_RUNTIME'
export const ORCA_DISABLE_BUN_AOT_RUNTIME_ENV = 'ORCA_DISABLE_BUN_AOT_RUNTIME'

const INSTALLED_PATH_SLOT = Symbol.for('orca.runtime.installedBunAotPath')

type InstalledSlot = { [INSTALLED_PATH_SLOT]?: string | null }

function installedSlot(): InstalledSlot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Symbol-keyed process-global slot matching app-environment.ts.
  return globalThis as unknown as InstalledSlot
}

/** Records the verified on-demand AOT runtime path resolved at startup (zero sync fs on hot paths). */
export function setInstalledBunAotRuntimePath(binaryPath: string | null): void {
  installedSlot()[INSTALLED_PATH_SLOT] = binaryPath && isAbsolute(binaryPath) ? binaryPath : null
}

export function getInstalledBunAotRuntimePath(): string | null {
  return installedSlot()[INSTALLED_PATH_SLOT] ?? null
}

/**
 * Resolves the compiled multi-dispatch `orca-runtime` Bun AOT binary for Desktop helper processes
 * (`daemon-entry`, `daemon-relay-entry`, `session-scanner-service-entry`, `computer-sidecar`,
 * `backend-entry`). Respects `ORCA_DISABLE_BUN_AOT_RUNTIME=1` as an instant kill-switch.
 */
export function resolveDesktopBunAotRuntimePath(
  env: NodeJS.ProcessEnv = process.env
): string | null {
  if (env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] === '1') {
    return null
  }
  const installed = getInstalledBunAotRuntimePath()
  if (installed) {
    return installed
  }
  if (hasAppEnvironment()) {
    const appEnv = getAppEnvironment()
    if (typeof appEnv.isPackaged === 'function' && appEnv.isPackaged()) {
      return null
    }
  }
  const configured = env[ORCA_DESKTOP_BUN_AOT_RUNTIME_ENV]?.trim()
  if (!configured || !isAbsolute(configured)) {
    return null
  }
  return configured
}

/** The installed runtime never contains the desktop core, so only a dev build can be selected. */
export function resolveDevBunAotCoreRuntimePath(
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const configured = env[ORCA_DESKTOP_BUN_AOT_CORE_RUNTIME_ENV]?.trim()
  return configured &&
    isAbsolute(configured) &&
    env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] !== '1' &&
    hasAppEnvironment() &&
    !getAppEnvironment().isPackaged()
    ? configured
    : null
}

/**
 * Physical directory holding Electron's packaged resources (or checkout root in dev) so external
 * `orca-runtime` children in userData can resolve packaged native addons and bundled assets.
 */
export function resolveDesktopAppResourcesPath(
  relocatedExecPath?: string,
  env: NodeJS.ProcessEnv = process.env
): string | undefined {
  const inherited = env[ORCA_APP_RESOURCES_PATH_ENV]?.trim()
  if (inherited && isAbsolute(inherited)) {
    return inherited
  }
  if (relocatedExecPath && process.platform === 'win32') {
    return join(dirname(relocatedExecPath), 'resources')
  }
  if (hasAppEnvironment() && !getAppEnvironment().isPackaged()) {
    const appPath = getAppEnvironment().getAppPath()
    if (appPath && isAbsolute(appPath)) {
      return appPath
    }
  }
  const resourcesPath =
    'resourcesPath' in process && typeof process.resourcesPath === 'string'
      ? process.resourcesPath
      : undefined
  return resourcesPath && isAbsolute(resourcesPath) ? resourcesPath : undefined
}

export function desktopAppResourcesPathEnv(
  relocatedExecPath?: string,
  env: NodeJS.ProcessEnv = process.env
): Record<string, string> {
  const resourcesPath = resolveDesktopAppResourcesPath(relocatedExecPath, env)
  return resourcesPath ? { [ORCA_APP_RESOURCES_PATH_ENV]: resourcesPath } : {}
}
