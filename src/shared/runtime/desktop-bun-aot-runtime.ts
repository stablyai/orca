import { dirname, isAbsolute, join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../app-lifecycle/app-environment'
import type { BunAotStagedHelper } from './bun-aot-rollout-policy'

export const ORCA_APP_RESOURCES_PATH_ENV = 'ORCA_APP_RESOURCES_PATH'
export const ORCA_DESKTOP_BUN_AOT_RUNTIME_ENV = 'ORCA_DESKTOP_BUN_AOT_RUNTIME'
/** Path of a `build:desktop:bun-aot-core` binary; unpackaged apps only. */
export const ORCA_DESKTOP_BUN_AOT_CORE_RUNTIME_ENV = 'ORCA_DESKTOP_BUN_AOT_CORE_RUNTIME'
/** Path of a `build:desktop:daemon-jit` binary; unpackaged apps only. */
export const ORCA_DAEMON_JIT_RUNTIME_ENV = 'ORCA_DAEMON_JIT_RUNTIME'
export const ORCA_DISABLE_BUN_AOT_RUNTIME_ENV = 'ORCA_DISABLE_BUN_AOT_RUNTIME'

type StagedHelperResolver = (helper: BunAotStagedHelper) => string | null

type GlobalWithBunAotSlots = {
  __orcaInstalledBunAotPath?: string | null
  __orcaStagedBunAotHelperResolver?: StagedHelperResolver | null
  __orcaBunAotHelpersHeld?: boolean
  __orcaBunAotProvenPath?: string | null
  __orcaBunAotRuntimeChanged?: () => void
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Literal properties on globalThis avoid computed Symbol keys that taint globalThis for Bun AOT --trim.
export const bunAotGlobals = globalThis as GlobalWithBunAotSlots

/** Records the verified on-demand AOT runtime path resolved at startup (zero sync fs on hot paths). */
export function setInstalledBunAotRuntimePath(binaryPath: string | null): void {
  bunAotGlobals.__orcaInstalledBunAotPath = binaryPath && isAbsolute(binaryPath) ? binaryPath : null
  bunAotGlobals.__orcaBunAotRuntimeChanged?.()
}

export function getInstalledBunAotRuntimePath(): string | null {
  return bunAotGlobals.__orcaInstalledBunAotPath ?? null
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

export function setBunAotHelpersHeld(held: boolean): void {
  bunAotGlobals.__orcaBunAotHelpersHeld = held
  bunAotGlobals.__orcaBunAotRuntimeChanged?.()
}

/** The binary whose run during the hold succeeded; a helper in use never leaves Electron without it. */
export function setProvenBunAotRuntimePath(binaryPath: string | null): void {
  bunAotGlobals.__orcaBunAotProvenPath = binaryPath
}

/** Applies what the backend process, which ran the scan, knows about the runtime. */
export function applyBunAotRuntimeState(state: {
  path: string | null
  held: boolean
  proven?: boolean
}): void {
  setProvenBunAotRuntimePath(state.proven ? state.path : null)
  setBunAotHelpersHeld(state.held)
  setInstalledBunAotRuntimePath(state.path)
}

export function bunAotRuntimeProvenReady(): boolean {
  const ready = resolveReadyDesktopBunAotRuntimePath()
  return ready !== null && ready === bunAotGlobals.__orcaBunAotProvenPath
}

/** For short-lived helpers someone may be waiting on: null while macOS has yet to scan the binary. */
export function resolveReadyDesktopBunAotRuntimePath(): string | null {
  return bunAotGlobals.__orcaBunAotHelpersHeld ? null : resolveDesktopBunAotRuntimePath()
}

export function setStagedBunAotHelperResolver(resolver: StagedHelperResolver | null): void {
  bunAotGlobals.__orcaStagedBunAotHelperResolver = resolver
}

/**
 * Runtime for a helper with its own switch in `config/bun-aot-policy/staged-helpers/`. Call it at
 * each launch: live policy, opt-out and that helper's own failures all apply to the next one.
 */
export function resolveStagedHelperBunAotRuntimePath(helper: BunAotStagedHelper): string | null {
  if (process.env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] === '1') {
    return null
  }
  const resolver = bunAotGlobals.__orcaStagedBunAotHelperResolver
  if (resolver) {
    return resolver(helper)
  }
  // Without its switch an installed runtime stays off; only the development override is left.
  return getInstalledBunAotRuntimePath() ? null : resolveDesktopBunAotRuntimePath()
}

export const DAEMON_JIT_HELPERS: Partial<Record<NodeJS.Platform, BunAotStagedHelper>> = {
  linux: 'linux-daemon-v4',
  // Falling back to Node is slow on Intel, so it ramps apart.
  darwin: process.arch === 'x64' ? 'macos-daemon-v5-x64' : 'macos-daemon-v5',
  win32: 'windows-daemon-v4'
}

/** AppImages use this instead, and only for a daemon that runs from the extracted copy. */
export const APPIMAGE_DAEMON_HELPER: BunAotStagedHelper =
  process.arch === 'arm64' ? 'linux-daemon-appimage-arm64-v4' : 'linux-daemon-appimage-v4'

/** The daemon-only AOT runtime, which only Macs download. */
export const DAEMON_JIT_RUNTIME_NAME = 'orca-daemon-runtime'

export function resolveDaemonJitRuntimePath(
  env: NodeJS.ProcessEnv = process.env,
  helper = DAEMON_JIT_HELPERS[process.platform]
): string | null {
  if (!helper || env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] === '1') {
    return null
  }
  const resolver = bunAotGlobals.__orcaStagedBunAotHelperResolver
  if (resolver) {
    return resolver(helper)
  }
  return resolveDevRuntimePath(ORCA_DAEMON_JIT_RUNTIME_ENV, env)
}

/** The installed runtime never contains the desktop core, so only a dev build can be selected. */
export function resolveDevBunAotCoreRuntimePath(
  env: NodeJS.ProcessEnv = process.env
): string | null {
  return resolveDevRuntimePath(ORCA_DESKTOP_BUN_AOT_CORE_RUNTIME_ENV, env)
}

function resolveDevRuntimePath(name: string, env: NodeJS.ProcessEnv): string | null {
  const configured = env[name]?.trim()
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
