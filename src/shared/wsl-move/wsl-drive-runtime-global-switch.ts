// What switching a WSL global default to Windows must save first, so no project or sign-in moves unasked.
import { getRepoExecutionHostId, LOCAL_EXECUTION_HOST_ID } from '../execution-host/execution-host'
import {
  normalizeGlobalWindowsRuntimeDefault,
  type LocalWindowsRuntimePreference
} from '../execution-host/project-runtime-preference'
import { parseWslUncPath } from '../file-access/wsl-paths'
import type { GlobalSettings } from '../settings/global-settings-types'
import {
  wslDistroOf,
  type AskProject,
  type AskRepo,
  type WslDriveRuntimeAskState
} from './wsl-drive-runtime-ask'

export type GlobalSwitchPin = { projectId: string; preference: LocalWindowsRuntimePreference }

type AccountSettings = Pick<
  GlobalSettings,
  'localWindowsRuntimeDefault' | 'localAccountRuntime' | 'localAccountWslDistro'
> & { wslDriveRuntimeAsk?: WslDriveRuntimeAskState }

export type GlobalSwitchPlan = {
  /** Each local project inheriting WSL keeps its distro explicitly, and gets its own ask later. */
  pins: GlobalSwitchPin[]
  /** No single runtime keeps these as they are (workspaces in another distro): asked one by one first. */
  conflicts: string[]
  /** Saved in one write with the flip: an 'auto' account target held where it was, and that we held it. */
  settings: Partial<AccountSettings>
}

type SwitchInput = {
  projects: readonly AskProject[]
  repos: readonly AskRepo[]
  /** Paths of each repo's workspaces, which a project with no saved runtime may run by their own distro. */
  worktreePathsByRepo: Readonly<Record<string, readonly string[]>>
  settings: Partial<AccountSettings> | null | undefined
  /** Conflicts already answered on their own card, or with none: pinned to the default's distro like the rest. */
  pinConflicts?: readonly string[]
}

function localRepos(project: AskProject, reposById: ReadonlyMap<string, AskRepo>): AskRepo[] {
  return project.sourceRepoIds
    .map((id) => reposById.get(id))
    .filter(
      (repo): repo is AskRepo => !!repo && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
    )
}

/** Null when the default isn't WSL with a distro, which has nothing to switch from. */
export function planGlobalSwitchToWindows(input: SwitchInput): GlobalSwitchPlan | null {
  const normalized = normalizeGlobalWindowsRuntimeDefault(
    input.settings?.localWindowsRuntimeDefault
  )
  if (normalized.kind !== 'wsl' || !normalized.distro) {
    return null
  }
  const distro = normalized.distro
  const reposById = new Map(input.repos.map((repo) => [repo.id, repo]))
  const pins: GlobalSwitchPin[] = []
  const conflicts: string[] = []
  let explicitWsl = false
  for (const project of input.projects) {
    const local = localRepos(project, reposById)
    const kind = project.localWindowsRuntimePreference?.kind
    if (local.length === 0) {
      continue
    }
    if (kind === 'wsl') {
      explicitWsl = true
      continue
    }
    if (kind !== undefined && kind !== 'inherit-global') {
      continue
    }
    if (kind === undefined && infersOtherDistro(local, input.worktreePathsByRepo, distro)) {
      // A pin would override paths that infer another distro; with a C:\ checkout too, it is asked first.
      if (local.some((repo) => !parseWslUncPath(repo.path))) {
        if (input.pinConflicts?.includes(project.id)) {
          pins.push({ projectId: project.id, preference: { kind: 'wsl', distro } })
        } else {
          conflicts.push(project.id)
        }
      }
      continue
    }
    pins.push({ projectId: project.id, preference: { kind: 'wsl', distro } })
  }
  const auto = (input.settings?.localAccountRuntime ?? 'auto') === 'auto'
  const hold = auto && (pins.length > 0 || explicitWsl)
  return {
    pins,
    conflicts,
    settings: {
      ...(hold
        ? {
            localAccountRuntime: 'wsl' as const,
            localAccountWslDistro: distro,
            wslDriveRuntimeAsk: {
              ...input.settings?.wslDriveRuntimeAsk,
              accountHold: {
                distro,
                previousWslDistro: input.settings?.localAccountWslDistro ?? null
              }
            }
          }
        : {}),
      localWindowsRuntimeDefault: { kind: 'windows-host' }
    }
  }
}

/** Whether the lists the release reads are complete: startup loads settings before projects, and workspaces last. */
export function accountHoldReleaseReady(input: {
  sessionReady: boolean
  projects: readonly AskProject[]
  repos: readonly AskRepo[]
  worktreePathsByRepo: Readonly<Record<string, readonly string[]>>
}): boolean {
  if (!input.sessionReady) {
    return false
  }
  const reposById = new Map(input.repos.map((repo) => [repo.id, repo]))
  return input.projects.every((project) =>
    project.sourceRepoIds.every((id) => {
      const repo = reposById.get(id)
      // A repo not loaded yet, or (with no saved runtime) its unlisted workspaces, may still run in WSL.
      if (!repo) {
        return false
      }
      return (
        project.localWindowsRuntimePreference !== undefined ||
        getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
        input.worktreePathsByRepo[id] !== undefined
      )
    })
  )
}

/** Once no local project runs in WSL, a target this switch held returns to 'auto' (unless the user changed it since). */
export function releaseAccountHold(
  input: Omit<SwitchInput, 'worktreePathsByRepo'> & {
    worktreePathsByRepo?: SwitchInput['worktreePathsByRepo']
    windowsProjectId?: string
  }
): Partial<AccountSettings> | null {
  const hold = input.settings?.wslDriveRuntimeAsk?.accountHold
  if (!hold) {
    return null
  }
  const reposById = new Map(input.repos.map((repo) => [repo.id, repo]))
  const worktrees = input.worktreePathsByRepo ?? {}
  const stillWsl = input.projects.some((project) => {
    const local = localRepos(project, reposById)
    if (project.id === input.windowsProjectId || local.length === 0) {
      return false
    }
    // With no saved runtime, a `\\wsl.localhost` path still runs in its own distro.
    const infersWsl =
      project.localWindowsRuntimePreference === undefined &&
      local.some((repo) =>
        [repo.path, ...(worktrees[repo.id] ?? [])].some((path) => parseWslUncPath(path) !== null)
      )
    return (
      infersWsl || wslDistroOf(project, input.settings?.localWindowsRuntimeDefault) !== undefined
    )
  })
  if (stillWsl) {
    return null
  }
  const { accountHold: _released, ...askState } = input.settings?.wslDriveRuntimeAsk ?? {}
  const untouched =
    input.settings?.localAccountRuntime === 'wsl' &&
    input.settings.localAccountWslDistro === hold.distro
  return {
    wslDriveRuntimeAsk: askState,
    ...(untouched
      ? { localAccountRuntime: 'auto' as const, localAccountWslDistro: hold.previousWslDistro }
      : {})
  }
}

function infersOtherDistro(
  repos: readonly AskRepo[],
  worktreePathsByRepo: Readonly<Record<string, readonly string[]>>,
  distro: string
): boolean {
  const wanted = distro.toLowerCase()
  return repos.some((repo) =>
    [repo.path, ...(worktreePathsByRepo[repo.id] ?? [])].some((path) => {
      const inferred = parseWslUncPath(path)?.distro
      return inferred !== undefined && inferred.toLowerCase() !== wanted
    })
  )
}
