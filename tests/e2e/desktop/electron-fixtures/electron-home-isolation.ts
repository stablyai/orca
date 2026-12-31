import os from 'node:os'
import path from 'node:path'
import { AGENT_ROOT_ENV_ALLOWLIST } from '../../../../src/main/ai-vault/scan-service/session-scanner-service-env'
import {
  HOME_ENV_KEYS,
  isolatedHomeEnvironment
} from '../../../../config/scripts/test-runtime/environment/isolated-home-environment.mjs'
import { hideInheritedAgentPrograms } from './agent-free-path'

type ElectronHomeIsolationOptions = {
  inheritedEnv: NodeJS.ProcessEnv
  launchEnv: NodeJS.ProcessEnv
  extraEnv: Record<string, string>
  userDataDir: string
  realHome?: string
}

export type ElectronHomeIsolation = {
  // Playwright's electron.launch rejects unset (undefined) env entries.
  env: Record<string, string>
  isolatedHome: string
  realHome: string
}

function normalizeComparablePath(candidatePath: string, platform = process.platform): string {
  const normalized = path.resolve(candidatePath)
  return platform === 'win32' ? normalized.toLowerCase() : normalized
}

export function areSameHomePath(left: string, right: string, platform = process.platform): boolean {
  return normalizeComparablePath(left, platform) === normalizeComparablePath(right, platform)
}

function assertOverlayDoesNotReplaceIsolation(
  overlay: NodeJS.ProcessEnv | Record<string, string>,
  overlayName: string
): void {
  const restrictedKey = Object.keys(overlay).find((key) => HOME_ENV_KEYS.has(key.toUpperCase()))
  if (restrictedKey) {
    throw new Error(`${overlayName}.${restrictedKey} cannot override the E2E home boundary`)
  }
}

function definedEnvEntries(env: NodeJS.ProcessEnv): [string, string][] {
  return Object.entries(env).flatMap(([key, value]) => (value === undefined ? [] : [[key, value]]))
}

export function createElectronHomeIsolation({
  inheritedEnv,
  launchEnv,
  extraEnv,
  userDataDir,
  realHome = os.homedir()
}: ElectronHomeIsolationOptions): ElectronHomeIsolation {
  assertOverlayDoesNotReplaceIsolation(launchEnv, 'launchEnv')
  assertOverlayDoesNotReplaceIsolation(extraEnv, 'orcaAppExtraEnv')

  const isolatedEnv = isolatedHomeEnvironment(inheritedEnv, userDataDir)
  const isolatedHome = isolatedEnv.HOME
  // Refuse real HOME before launch; userData isolation alone does not change app.getPath(home).
  if (areSameHomePath(isolatedHome, realHome)) {
    throw new Error('Refusing to launch E2E with the developer home as its isolated HOME')
  }

  const isolateSessionHistory =
    (extraEnv.ORCA_E2E_ISOLATE_SESSION_HISTORY ??
      launchEnv.ORCA_E2E_ISOLATE_SESSION_HISTORY ??
      inheritedEnv.ORCA_E2E_ISOLATE_SESSION_HISTORY) === '1'
  const ambient: Record<string, string> = { ...isolatedEnv }
  if (isolateSessionHistory) {
    // Relocated agent homes bypass HOME, including mixed-case Windows environment keys.
    const roots = new Set<string>(AGENT_ROOT_ENV_ALLOWLIST)
    for (const key of Object.keys(ambient)) {
      if (roots.has(key.toUpperCase())) {
        delete ambient[key]
      }
    }
    if (process.platform === 'win32') {
      ambient.APPDATA = path.join(isolatedHome, 'AppData', 'Roaming')
      ambient.LOCALAPPDATA = path.join(isolatedHome, 'AppData', 'Local')
    }
  }
  const requestedEnv: Record<string, string> = {
    ...ambient,
    ...Object.fromEntries(definedEnvEntries(launchEnv)),
    ...extraEnv
  }
  if (process.platform !== 'win32' && requestedEnv.PATH) {
    requestedEnv.PATH = hideInheritedAgentPrograms({
      inheritedPath: inheritedEnv.PATH ?? '',
      requestedPath: requestedEnv.PATH,
      isolatedHome
    })
  }

  return {
    isolatedHome,
    realHome,
    env: {
      ...requestedEnv,
      ORCA_E2E_USER_DATA_DIR: userDataDir,
      ORCA_E2E_HOME_DIR: isolatedHome
    }
  }
}

export function assertElectronResolvedIsolatedHome(
  actualHome: string,
  isolation: Pick<ElectronHomeIsolation, 'isolatedHome' | 'realHome'>
): void {
  if (
    !areSameHomePath(actualHome, isolation.isolatedHome) ||
    areSameHomePath(actualHome, isolation.realHome)
  ) {
    // Safety failures reach shared CI artifacts; omit native usernames/home paths.
    throw new Error('Electron E2E HOME escaped the disposable profile boundary')
  }
}
