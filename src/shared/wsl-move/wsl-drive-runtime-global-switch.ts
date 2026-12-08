// What switching a WSL global default to Windows must save first, so no project or sign-in moves unasked.
import { getRepoExecutionHostId, LOCAL_EXECUTION_HOST_ID } from '../execution-host/execution-host'
import {
  normalizeGlobalWindowsRuntimeDefault,
  type GlobalWindowsRuntimeDefault,
  type LocalWindowsRuntimePreference
} from '../execution-host/project-runtime-preference'
import { parseWslUncPath } from '../file-access/wsl-paths'
import type { GlobalSettings } from '../settings/global-settings-types'
import type { AskProject, AskRepo } from './wsl-drive-runtime-ask'

export type GlobalSwitchPin = { projectId: string; preference: LocalWindowsRuntimePreference }

export type GlobalSwitchPlan = {
  /** Each local project inheriting WSL keeps its distro explicitly, and gets its own ask later. */
  pins: GlobalSwitchPin[]
  /** Saved with the flip: the account target 'auto' followed, held where it was. */
  settings: Partial<
    Pick<
      GlobalSettings,
      'localWindowsRuntimeDefault' | 'localAccountRuntime' | 'localAccountWslDistro'
    >
  >
}

/** Null when the default isn't WSL with a distro, which has nothing to switch from. */
export function planGlobalSwitchToWindows(input: {
  projects: readonly AskProject[]
  repos: readonly AskRepo[]
  /** Paths of each repo's workspaces, which a project with no saved runtime may run by their own distro. */
  worktreePathsByRepo: Readonly<Record<string, readonly string[]>>
  globalDefault: GlobalWindowsRuntimeDefault | undefined
  localAccountRuntime: GlobalSettings['localAccountRuntime'] | undefined
}): GlobalSwitchPlan | null {
  const normalized = normalizeGlobalWindowsRuntimeDefault(input.globalDefault)
  if (normalized.kind !== 'wsl' || !normalized.distro) {
    return null
  }
  const distro = normalized.distro
  const reposById = new Map(input.repos.map((repo) => [repo.id, repo]))
  const pins: GlobalSwitchPin[] = []
  for (const project of input.projects) {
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
    if (local.length === 0) {
      continue
    }
    if (kind === undefined && infersOtherDistro(local, input.worktreePathsByRepo, distro)) {
      // Pinning would override the `\\wsl.localhost` paths that pick another distro today.
      continue
    }
    pins.push({ projectId: project.id, preference: { kind: 'wsl', distro } })
  }
  const holdAccounts = (input.localAccountRuntime ?? 'auto') === 'auto' && pins.length > 0
  return {
    pins,
    settings: {
      ...(holdAccounts
        ? { localAccountRuntime: 'wsl' as const, localAccountWslDistro: distro }
        : {}),
      localWindowsRuntimeDefault: { kind: 'windows-host' }
    }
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
