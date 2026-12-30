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

declare const __ORCA_BUN_AOT__: boolean | undefined

type StagedHelperResolver = (helper: BunAotStagedHelper) => string | null

type GlobalWithBunAotSlots = typeof globalThis & {
  __orcaInstalledBunAotPath?: string | null
  __orcaStagedBunAotHelperResolver?: StagedHelperResolver | null
  __orcaBunAotHelpersHeld?: boolean
}

let aotInstalledBunAotPath: string | null = null
let aotStagedBunAotHelperResolver: StagedHelperResolver | null = null
let aotBunAotHelpersHeld = false

/** Records the verified on-demand AOT runtime path resolved at startup (zero sync fs on hot paths). */
export function setInstalledBunAotRuntimePath(binaryPath: string | null): void {
  const next = binaryPath && isAbsolute(binaryPath) ? binaryPath : null
  if (typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__) {
    aotInstalledBunAotPath = next
    return
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Literal property on globalThis outside Bun AOT shares state across Node/Electron bundles.
  ;(globalThis as GlobalWithBunAotSlots).__orcaInstalledBunAotPath = next
}

export function getInstalledBunAotRuntimePath(): string | null {
  if (typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__) {
    return aotInstalledBunAotPath
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Literal property on globalThis outside Bun AOT shares state across Node/Electron bundles.
  return (globalThis as GlobalWithBunAotSlots).__orcaInstalledBunAotPath ?? null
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
  if (typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__) {
    aotBunAotHelpersHeld = held
    return
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Literal property on globalThis outside Bun AOT shares state across Node/Electron bundles.
  ;(globalThis as GlobalWithBunAotSlots).__orcaBunAotHelpersHeld = held
}

/** For short-lived helpers someone may be waiting on: null while macOS has yet to scan the binary. */
export function resolveReadyDesktopBunAotRuntimePath(): string | null {
  const held =
    typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__
      ? aotBunAotHelpersHeld
      : // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Literal property on globalThis outside Bun AOT shares state across Node/Electron bundles.
        Boolean((globalThis as GlobalWithBunAotSlots).__orcaBunAotHelpersHeld)
  return held ? null : resolveDesktopBunAotRuntimePath()
}

export function setStagedBunAotHelperResolver(resolver: StagedHelperResolver | null): void {
  if (typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__) {
    aotStagedBunAotHelperResolver = resolver
    return
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Literal property on globalThis outside Bun AOT shares state across Node/Electron bundles.
  ;(globalThis as GlobalWithBunAotSlots).__orcaStagedBunAotHelperResolver = resolver
}

function getStagedBunAotHelperResolver(): StagedHelperResolver | null {
  if (typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__) {
    return aotStagedBunAotHelperResolver
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Literal property on globalThis outside Bun AOT shares state across Node/Electron bundles.
  return (globalThis as GlobalWithBunAotSlots).__orcaStagedBunAotHelperResolver ?? null
}

/**
 * Runtime for a helper with its own switch in `config/bun-aot-policy/staged-helpers/`. Call it at
 * each launch: live policy, opt-out and that helper's own failures all apply to the next one.
 */
export function resolveStagedHelperBunAotRuntimePath(helper: BunAotStagedHelper): string | null {
  if (process.env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] === '1') {
    return null
  }
  const resolver = getStagedBunAotHelperResolver()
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

/** The daemon-only AOT runtime, which only Macs download. */
export const DAEMON_JIT_RUNTIME_NAME = 'orca-daemon-runtime'

export function resolveDaemonJitRuntimePath(env: NodeJS.ProcessEnv = process.env): string | null {
  const helper = DAEMON_JIT_HELPERS[process.platform]
  if (!helper || env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] === '1') {
    return null
  }
  const resolver = getStagedBunAotHelperResolver()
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
