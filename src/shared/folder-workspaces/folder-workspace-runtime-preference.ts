import type { Project } from '../project/project-types'
import { projectMatchesRepo } from '../project/project-repo-match'
import { getRepoExecutionHostId, LOCAL_EXECUTION_HOST_ID } from '../execution-host/execution-host'
import {
  getWorkspaceRuntimePreference,
  normalizeProjectRuntimePreference,
  type LocalWindowsRuntimePreference
} from '../execution-host/project-runtime-preference'
import type { FolderWorkspace } from './folder-workspace-types'
import {
  findFolderWorkspaceCandidateRepos,
  resolveQualifiedFolderWorkspaceResult,
  type FolderWorkspaceHostState
} from './folder-workspace-execution-host'

type RuntimeProject = Pick<Project, 'id' | 'sourceRepoIds' | 'localWindowsRuntimePreference'>

/** A local folder spanning several repos runs where all their projects agree, else where its path
 *  and the global default place it. Single-repo and repo-less folders are not resolved here. */
export function localMultiRepoFolderRuntimePreference(
  state: FolderWorkspaceHostState,
  projects: readonly RuntimeProject[],
  folderWorkspaceId: string,
  selectedFolder?: FolderWorkspace
): {
  folderPath: string
  preference: LocalWindowsRuntimePreference
  /** False when the path or the global default picked the runtime. */
  projectChosen: boolean
} | null {
  const scoped = {
    ...state,
    folderWorkspaces: selectedFolder ? [selectedFolder] : state.folderWorkspaces
  }
  const result = resolveQualifiedFolderWorkspaceResult(scoped, folderWorkspaceId)
  if (result.kind !== 'selected' || result.value.hostId !== LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  const repos = findFolderWorkspaceCandidateRepos(
    {
      ...scoped,
      repos: state.repos.filter((repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID)
    },
    folderWorkspaceId
  )
  if (repos.length < 2) {
    return null
  }
  const preferences = repos.map((repo) =>
    normalizeProjectRuntimePreference(
      projects.find((project) => projectMatchesRepo(project, repo.id))
        ?.localWindowsRuntimePreference
    )
  )
  const [first] = preferences
  // Repos agree on where they run; Orca's own Git placement is kept only when they agree on it too.
  const runsWith = (p: LocalWindowsRuntimePreference) =>
    p.kind === 'wsl' ? `wsl:${p.distro}` : p.kind
  const agreed =
    first.kind !== 'inherit-global' &&
    preferences.every((preference) => runsWith(preference) === runsWith(first))
  const sameGit = preferences.every(
    (p) => p.kind !== 'wsl' || first.kind !== 'wsl' || p.git === first.git
  )
  const shared = !agreed
    ? undefined
    : sameGit || first.kind !== 'wsl'
      ? first
      : { kind: 'wsl' as const, distro: first.distro }
  const folderPath = result.value.workspace.folderPath
  return {
    folderPath,
    preference: getWorkspaceRuntimePreference(shared, folderPath),
    projectChosen: Boolean(shared)
  }
}
