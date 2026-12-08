/**
 * The once-only ask for Windows-drive (`C:\…`) projects whose runtime is WSL, and for a WSL global
 * default: their agents ran through the WSL bridge, which is going away. Decided from saved state
 * only, so evaluating it never spawns wsl.exe or boots a distro. Answering is always a click.
 */
import { getRepoExecutionHostId, LOCAL_EXECUTION_HOST_ID } from '../execution-host/execution-host'
import { resolveProjectExecutionRuntime } from '../execution-host/project-execution-runtime'
import {
  normalizeGlobalWindowsRuntimeDefault,
  type GlobalWindowsRuntimeDefault,
  type LocalWindowsRuntimePreference
} from '../execution-host/project-runtime-preference'
import { parseWslUncPath } from '../file-access/wsl-paths'
import type { Project } from '../project/project-types'
import type { Repo } from '../repository/repo-types'

/** "Not now" holds the ask back this long. */
export const WSL_DRIVE_RUNTIME_ASK_SNOOZE_MS = 7 * 24 * 60 * 60 * 1000

/** When each "Not now" lapses (epoch ms). Nothing else is stored: an answer changes the runtime. */
export type WslDriveRuntimeAskState = {
  projects?: Record<string, number>
  globalDefault?: number
}

export type WslDriveRuntimeAskSetting = {
  /** "Not now" on the ask to move WSL-runtime Windows-drive projects to Windows. */
  wslDriveRuntimeAsk?: WslDriveRuntimeAskState
}

export type WslDriveRuntimeAskSettings = WslDriveRuntimeAskSetting & {
  localWindowsRuntimeDefault?: GlobalWindowsRuntimeDefault
}

export type WslDriveRuntimeAskProject = {
  projectId: string
  displayName: string
  /** Null when the WSL runtime names no distro (a global default left without one). */
  distro: string | null
}

type AskProject = Pick<
  Project,
  'id' | 'displayName' | 'sourceRepoIds' | 'localWindowsRuntimePreference'
>
type AskRepo = Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>

function isWindowsDrivePath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path)
}

function snoozed(until: number | undefined, now: number): boolean {
  return typeof until === 'number' && now < until
}

/** The WSL distro the project runs in, or undefined when its runtime isn't WSL. */
function wslDistroOf(
  project: AskProject,
  globalDefault: GlobalWindowsRuntimeDefault | undefined
): string | null | undefined {
  // No WSL facts are passed in, so a missing distro can't make this read as Windows.
  const resolution = resolveProjectExecutionRuntime({
    appPlatform: 'win32',
    projectId: project.id,
    projectRuntimePreference: project.localWindowsRuntimePreference,
    globalWindowsRuntimeDefault: globalDefault
  })
  if (resolution.status === 'repair-required') {
    return resolution.repair.preferredRuntime.distro
  }
  return resolution.runtime.kind === 'wsl' ? resolution.runtime.distro : undefined
}

/** Projects to ask about: every folder on a local Windows drive, runtime WSL, not held back. */
export function wslDriveRuntimeAskProjects(input: {
  isWindows: boolean
  projects: readonly AskProject[]
  repos: readonly AskRepo[]
  settings: WslDriveRuntimeAskSettings | null | undefined
  now: number
}): WslDriveRuntimeAskProject[] {
  if (!input.isWindows || !input.settings) {
    return []
  }
  const reposById = new Map(input.repos.map((repo) => [repo.id, repo]))
  const asks: WslDriveRuntimeAskProject[] = []
  for (const project of input.projects) {
    if (snoozed(input.settings.wslDriveRuntimeAsk?.projects?.[project.id], input.now)) {
      continue
    }
    const repos = project.sourceRepoIds.map((id) => reposById.get(id))
    const onWindowsDrive =
      repos.length > 0 &&
      repos.every(
        (repo) =>
          repo !== undefined &&
          getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
          isWindowsDrivePath(repo.path)
      )
    if (!onWindowsDrive) {
      continue
    }
    const distro = wslDistroOf(project, input.settings.localWindowsRuntimeDefault)
    if (distro !== undefined) {
      asks.push({ projectId: project.id, displayName: project.displayName, distro })
    }
  }
  return asks
}

/** Whether to ask about a WSL global default. */
export function wslDriveRuntimeAsksGlobalDefault(input: {
  isWindows: boolean
  settings: WslDriveRuntimeAskSettings | null | undefined
  now: number
}): boolean {
  if (!input.isWindows || !input.settings) {
    return false
  }
  return (
    normalizeGlobalWindowsRuntimeDefault(input.settings.localWindowsRuntimeDefault).kind ===
      'wsl' && !snoozed(input.settings.wslDriveRuntimeAsk?.globalDefault, input.now)
  )
}

/** "Not now": the only write is the snooze itself. */
export function snoozeWslDriveRuntimeAsk(
  state: WslDriveRuntimeAskState | undefined,
  target: { projectId: string } | 'global-default',
  now: number
): WslDriveRuntimeAskState {
  const until = now + WSL_DRIVE_RUNTIME_ASK_SNOOZE_MS
  if (target === 'global-default') {
    return { ...state, globalDefault: until }
  }
  return { ...state, projects: { ...state?.projects, [target.projectId]: until } }
}

/**
 * Switching the global default to Windows must not move a project behind the user's back: each local
 * one inheriting WSL keeps the distro it runs in now, explicitly, and a Windows-drive one gets its own
 * ask, whose blockers it hasn't passed yet.
 */
export function projectsPinnedBeforeGlobalSwitch(
  projects: readonly AskProject[],
  repos: readonly AskRepo[],
  globalDefault: GlobalWindowsRuntimeDefault | undefined
): { projectId: string; preference: LocalWindowsRuntimePreference }[] {
  const normalized = normalizeGlobalWindowsRuntimeDefault(globalDefault)
  if (normalized.kind !== 'wsl' || !normalized.distro) {
    return []
  }
  const reposById = new Map(repos.map((repo) => [repo.id, repo]))
  const pins: { projectId: string; preference: LocalWindowsRuntimePreference }[] = []
  for (const project of projects) {
    const kind = project.localWindowsRuntimePreference?.kind
    if (kind !== undefined && kind !== 'inherit-global') {
      continue
    }
    const local = project.sourceRepoIds
      .map((id) => reposById.get(id))
      .filter(
        (repo): repo is AskRepo =>
          !!repo && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
      )
    // With no saved runtime, a `\\wsl.localhost` folder runs in its own distro whatever the default.
    const ownDistro = kind === undefined && local.some((repo) => parseWslUncPath(repo.path))
    // No distro: it couldn't run in WSL anyway, so Windows moves nothing.
    if (local.length > 0 && !ownDistro) {
      pins.push({ projectId: project.id, preference: { kind: 'wsl', distro: normalized.distro } })
    }
  }
  return pins
}
