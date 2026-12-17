import type { Repo } from '../../repository/repo-types'
import type { Worktree } from '../../worktree/types'
import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId
} from '../../execution-host/execution-host'
import type { ExecutionHostId } from '../../execution-host/execution-host'
import {
  getHostContextLabel,
  getMixedHostContextLabels as getSharedMixedHostContextLabels
} from '../../worktree/row-display/host-context-labels'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import {
  getProjectGroupingForRepo,
  type ProjectGroupingIndex
} from '../sections/project-section-grouping'
import type { WorktreeGroupEntry } from '../sections/worktree-group-entry'
import { getFolderWorkspaceHostId } from './folder-workspace-host-id'
import { getFolderWorkspaceWorktree } from '../../folder-workspaces/folder-workspace-worktree'
import type { RenderableFolderWorkspace } from '../folders/folder-workspace-lanes'
import type { RepoOfWorktree } from '../row-types'

function getRepoHostId(repoId: string, repoMap: Map<string, Repo>): ExecutionHostId | null {
  const repo = repoMap.get(repoId)
  return repo ? getRepoExecutionHostId(repo) : null
}

function getRepoHostLabel(
  repoId: string,
  repoMap: Map<string, Repo>,
  projectIndex: ProjectGroupingIndex | null,
  hostLabelById: ReadonlyMap<string, string> | undefined
): string | null {
  const setup = projectIndex?.setupByRepoId.get(repoId)
  if (setup) {
    return getHostContextLabel(setup.hostId, { hostLabelById })
  }
  const repo = repoMap.get(repoId)
  if (!repo) {
    return null
  }
  const hostId = getRepoExecutionHostId(repo)
  return getHostContextLabel(hostId, { hostLabelById })
}

export function getMixedHostContextLabels(
  group: WorktreeGroupEntry,
  repoMap: Map<string, Repo>,
  projectIndex: ProjectGroupingIndex | null,
  hostLabelById: ReadonlyMap<string, string> | undefined
): Map<string, string> | undefined {
  if (group.repoIds.size <= 1) {
    return undefined
  }
  const labelsByRepoId = new Map<string, string>()
  // Host identity, not the rendered label, determines whether rows are ambiguous:
  // two hosts can intentionally share a user-facing label.
  const uniqueHostIds = new Set<ExecutionHostId>()
  for (const repoId of group.repoIds) {
    const label = getRepoHostLabel(repoId, repoMap, projectIndex, hostLabelById)
    if (!label) {
      continue
    }
    labelsByRepoId.set(repoId, label)
    const setup = projectIndex?.setupByRepoId.get(repoId)
    const hostId = setup?.hostId ?? getRepoHostId(repoId, repoMap)
    if (hostId) {
      uniqueHostIds.add(hostId)
    }
  }
  return uniqueHostIds.size > 1 ? labelsByRepoId : undefined
}

/** Label notice rows by project-wide host ambiguity, even when rendered in pinned fallback.
 * allRepoIds decides ambiguity unfiltered; filtered noticeRepoIds gates eligibility so filters cannot make labels flicker. */
export type NoticeHostContext = {
  label: string
  /** Retain host identity for the card-compatible glyph/tooltip; label alone cannot select it. */
  hostId: ExecutionHostId
}

export function getNoticeHostContextLabels(
  noticeRepoIds: Iterable<string>,
  allRepoIds: Iterable<string>,
  repoMap: Map<string, Repo>,
  projectIndex: ProjectGroupingIndex | null,
  hostLabelById: ReadonlyMap<string, string> | undefined
): Map<string, NoticeHostContext> | undefined {
  const eligible = new Set(noticeRepoIds)
  if (eligible.size === 0) {
    return undefined
  }
  // Count host IDs, not labels: distinct hosts may deliberately share a display name.
  const hostIdsForProject = new Map<string, Set<string>>()
  const labelsByRepoId = new Map<string, NoticeHostContext>()
  const projectKeyByRepoId = new Map<string, string>()
  for (const repoId of allRepoIds) {
    const label = getRepoHostLabel(repoId, repoMap, projectIndex, hostLabelById)
    if (!label) {
      continue
    }
    const projectKey = getProjectGroupingForRepo(repoId, repoMap, projectIndex).projectId ?? repoId
    const hostId = projectIndex?.setupByRepoId.get(repoId)?.hostId ?? getRepoHostId(repoId, repoMap)
    if (hostId) {
      const hostIds = hostIdsForProject.get(projectKey) ?? new Set<string>()
      hostIds.add(hostId)
      hostIdsForProject.set(projectKey, hostIds)
    }
    if (eligible.has(repoId) && hostId) {
      labelsByRepoId.set(repoId, { label, hostId: hostId as ExecutionHostId })
      projectKeyByRepoId.set(repoId, projectKey)
    }
  }
  const mixed = new Map<string, NoticeHostContext>()
  for (const [repoId, context] of labelsByRepoId) {
    const projectKey = projectKeyByRepoId.get(repoId)
    if (projectKey && (hostIdsForProject.get(projectKey)?.size ?? 0) > 1) {
      mixed.set(repoId, context)
    }
  }
  return mixed.size > 0 ? mixed : undefined
}

/** Keyed by host-qualified identity: two hosts sharing an id need two labels. Folder workspaces
 * count toward the mix and get labels under their own row identity. */
export function getMixedWorktreeHostContextLabels(
  worktrees: readonly Worktree[],
  folderWorkspaces: readonly RenderableFolderWorkspace[],
  repoOf: RepoOfWorktree,
  hostLabelById: ReadonlyMap<string, string> | undefined,
  defaultHostId: ExecutionHostId
): Map<string, string> | undefined {
  let firstHostId: ExecutionHostId | undefined
  let isMixed = false
  for (const worktree of worktrees) {
    const hostId = getWorktreeExecutionHostId(worktree, repoOf(worktree), defaultHostId)
    if (firstHostId === undefined) {
      firstHostId = hostId
    } else if (hostId !== firstHostId) {
      isMixed = true
      break
    }
  }
  if (!isMixed) {
    for (const { folderWorkspace, projectGroup } of folderWorkspaces) {
      const hostId = getFolderWorkspaceHostId(folderWorkspace, projectGroup, defaultHostId)
      if (firstHostId === undefined) {
        firstHostId = hostId
      } else if (hostId !== firstHostId) {
        isMixed = true
        break
      }
    }
  }
  if (!isMixed) {
    return undefined
  }
  if (folderWorkspaces.length === 0) {
    return getSharedMixedHostContextLabels(worktrees, {
      getHostId: (worktree) =>
        getWorktreeExecutionHostId(worktree, repoOf(worktree), defaultHostId),
      getIdentity: getWorktreeHostIdentity,
      sources: { hostLabelById }
    })
  }
  const rows = [
    ...worktrees.map((worktree) => ({
      identity: getWorktreeHostIdentity(worktree),
      hostId: getWorktreeExecutionHostId(worktree, repoOf(worktree), defaultHostId)
    })),
    ...folderWorkspaces.map(({ folderWorkspace, projectGroup }) => ({
      identity: getWorktreeHostIdentity(getFolderWorkspaceWorktree(folderWorkspace)),
      hostId: getFolderWorkspaceHostId(folderWorkspace, projectGroup, defaultHostId)
    }))
  ]
  return getSharedMixedHostContextLabels(rows, {
    getHostId: (row) => row.hostId,
    getIdentity: (row) => row.identity,
    sources: { hostLabelById }
  })
}

export {
  getHostWorktreeCounts,
  getHostWorktreeIds,
  getLaneHostWorktreeCounts,
  getLaneHostWorktreeIds,
  getLaneHostWorktreeScope
} from './host-worktree-scope'
