import { getWorktreeExecutionHostId, type ExecutionHostId } from '../execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../folder-workspaces/folder-workspace-host-id'
import type { FolderWorkspace } from '../folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceHostIdentity } from '../folder-workspaces/folder-workspace-worktree'
import type { ProjectGroup } from '../project/groups/project-group-types'
import { workspaceIdentityOf } from '../window-ownership/window-claims'
import { filterFolderWorkspacesFromOtherDevices } from '../workspace-view/workspace-creator-visibility'
import { folderWorkspaceKey } from '../workspace/identity/workspace-scope'
import type { Worktree } from '../worktree/types'
import { composeWorktreeHostIdentity } from '../worktree/host-qualified-identity'
import {
  filterFolderWorkspacesForVisibleHosts,
  filterProjectGroupsForVisibleHosts,
  getFolderWorkspaceExecutionHostIdForRows
} from './hosts/host-filtering'
import type { ProjectWindowScope } from './project-window-scope'
import type { RepoOfWorktree } from './row-types'
import { withoutBotListedFolderWorkspaces } from './selection/visible-worktrees'

/** Scope folder workspaces and their owning project groups for a scoped window sidebar. */
export function scopeFolderWorkspacesForProjectWindow(args: {
  readonly scope: ProjectWindowScope | undefined
  readonly folderWorkspaces: readonly FolderWorkspace[]
  readonly projectGroups: readonly ProjectGroup[]
}): {
  readonly scopedFolderWorkspaces: FolderWorkspace[]
  readonly scopedProjectGroups: ProjectGroup[]
} {
  const { scope, folderWorkspaces, projectGroups } = args
  if (!scope) {
    return {
      scopedFolderWorkspaces: [...folderWorkspaces],
      scopedProjectGroups: [...projectGroups]
    }
  }
  if (scope.kind === 'pending' || scope.kind === 'project') {
    return { scopedFolderWorkspaces: [], scopedProjectGroups: [] }
  }
  const targetIdentities = new Set<string>()
  if (scope.workspaceTargets && scope.workspaceTargets.length > 0) {
    for (const target of scope.workspaceTargets) {
      targetIdentities.add(workspaceIdentityOf(target.hostId, target.workspaceKey))
    }
  } else {
    const keys = scope.workspaceKeys ?? [scope.workspaceKey]
    for (const key of keys) {
      targetIdentities.add(workspaceIdentityOf(scope.hostId, key))
    }
  }
  const scopedFolderWorkspaces = folderWorkspaces.filter((folder) => {
    if (folder.isArchived) {
      return false
    }
    const hostId = getFolderWorkspaceHostId(folder, projectGroups)
    return targetIdentities.has(workspaceIdentityOf(hostId, folderWorkspaceKey(folder.id)))
  })
  if (scopedFolderWorkspaces.length === 0) {
    return { scopedFolderWorkspaces: [], scopedProjectGroups: [] }
  }
  const neededGroupIds = new Set(scopedFolderWorkspaces.map((folder) => folder.projectGroupId))
  return {
    scopedFolderWorkspaces,
    scopedProjectGroups: projectGroups.filter((group) => neededGroupIds.has(group.id))
  }
}

/** Resolve visible folder workspaces and project groups for feed planning, respecting window scope and host/device filters. */
export function resolveFeedFolderScope(args: {
  readonly projectWindowScope: ProjectWindowScope | undefined
  readonly folderWorkspaces: readonly FolderWorkspace[]
  readonly projectGroups: readonly ProjectGroup[]
  readonly botListedWorktreeIdentities: ReadonlySet<string> | undefined
  readonly visibleHostIdSet: ReadonlySet<ExecutionHostId> | null
  readonly defaultHostId: ExecutionHostId
  readonly hideWorkspacesFromOtherDevices: boolean
  readonly pairedDeviceIdsByEnvironment: ReadonlyMap<string, string>
  /** Host identities listed despite the host and device filters, as for worktrees. */
  readonly forcedVisibleIdentities?: readonly string[]
}): {
  readonly visibleFolderWorkspaces: readonly FolderWorkspace[]
  readonly visibleProjectGroups: readonly ProjectGroup[]
  /** Forced folder identities only the filters hid. */
  readonly filterHiddenIdentities: ReadonlySet<string>
} {
  const isTabScope = args.projectWindowScope?.kind === 'tab'
  const scoped = scopeFolderWorkspacesForProjectWindow({
    scope: args.projectWindowScope,
    folderWorkspaces: args.folderWorkspaces,
    projectGroups: args.projectGroups
  })
  const filteredFolders = isTabScope
    ? scoped.scopedFolderWorkspaces
    : withoutBotListedFolderWorkspaces(
        scoped.scopedFolderWorkspaces,
        args.botListedWorktreeIdentities
      )
  const hostVisible = args.projectWindowScope
    ? filteredFolders
    : filterFolderWorkspacesForVisibleHosts(
        filteredFolders,
        args.projectGroups,
        args.visibleHostIdSet,
        args.defaultHostId
      )
  const visible = new Set(
    !isTabScope && args.hideWorkspacesFromOtherDevices
      ? filterFolderWorkspacesFromOtherDevices(hostVisible, args.pairedDeviceIdsByEnvironment)
      : hostVisible
  )
  const visibleProjectGroups = args.projectWindowScope
    ? scoped.scopedProjectGroups
    : filterProjectGroupsForVisibleHosts(
        args.projectGroups,
        args.visibleHostIdSet,
        args.defaultHostId
      )
  return keepForcedFolderWorkspaces({
    candidates: filteredFolders,
    visible,
    visibleProjectGroups,
    projectGroups: args.projectGroups,
    defaultHostId: args.defaultHostId,
    forcedVisibleIdentities: args.forcedVisibleIdentities
  })
}

/** Lists a forced folder (the active workspace) the host or device filters dropped from `visible`, with its
 *  project group, and returns its identities to tag Hidden. `candidates` already went through every other filter. */
export function keepForcedFolderWorkspaces(args: {
  readonly candidates: readonly FolderWorkspace[]
  readonly visible: ReadonlySet<FolderWorkspace>
  readonly visibleProjectGroups: readonly ProjectGroup[]
  readonly projectGroups: readonly ProjectGroup[]
  readonly defaultHostId: ExecutionHostId
  readonly forcedVisibleIdentities?: readonly string[]
}): {
  readonly visibleFolderWorkspaces: readonly FolderWorkspace[]
  readonly visibleProjectGroups: readonly ProjectGroup[]
  readonly filterHiddenIdentities: ReadonlySet<string>
} {
  const { visible, visibleProjectGroups } = args
  const forced = new Set(args.forcedVisibleIdentities)
  const filterHiddenIdentities = new Set<string>()
  const forcedGroupIds = new Set<string>()
  const visibleFolderWorkspaces = args.candidates.filter((folder) => {
    if (visible.has(folder) || forced.size === 0) {
      return visible.has(folder)
    }
    // The folder's own host, or its project group's, as rows and the active workspace spell it.
    const group = args.projectGroups.find((entry) => entry.id === folder.projectGroupId)
    const hostId = getFolderWorkspaceExecutionHostIdForRows({
      folderWorkspace: folder,
      projectGroup: group,
      defaultHostId: args.defaultHostId
    })
    const identities = [
      getFolderWorkspaceHostIdentity(folder),
      composeWorktreeHostIdentity(hostId, folderWorkspaceKey(folder.id))
    ]
    if (!identities.some((identity) => forced.has(identity))) {
      return false
    }
    identities.forEach((identity) => filterHiddenIdentities.add(identity))
    forcedGroupIds.add(folder.projectGroupId)
    return true
  })
  return {
    visibleFolderWorkspaces,
    visibleProjectGroups:
      forcedGroupIds.size === 0
        ? visibleProjectGroups
        : args.projectGroups.filter(
            (group) => visibleProjectGroups.includes(group) || forcedGroupIds.has(group.id)
          ),
    filterHiddenIdentities
  }
}

/** Collect host-qualified identities in a tab window's workspace lineage subtree (including cross-host and folder-nested children). */
export function collectTabSubtreeIdentities(
  scope: Extract<ProjectWindowScope, { kind: 'workspace' | 'tab' }>,
  allWorktrees: readonly Worktree[],
  repoOf: RepoOfWorktree,
  defaultHostId: ExecutionHostId,
  worktreeLineageById?: Readonly<Record<string, { readonly parentWorktreeId?: string | null }>>,
  lineageParentIdentities?: ReadonlyMap<string, string>
): Set<string> {
  const rootIdentity = workspaceIdentityOf(scope.hostId, scope.workspaceKey)
  const included = new Set<string>([rootIdentity])
  for (const worktree of allWorktrees) {
    const resolvedHostId = getWorktreeExecutionHostId(worktree, repoOf(worktree), defaultHostId)
    const wtIdentity = workspaceIdentityOf(resolvedHostId, worktree.id)
    let cursor: string | null = wtIdentity
    const seen = new Set<string>()
    while (cursor && !seen.has(cursor)) {
      if (cursor === rootIdentity || included.has(cursor)) {
        included.add(wtIdentity)
        break
      }
      seen.add(cursor)
      const crossStoreParent: string | undefined = lineageParentIdentities?.get(cursor)
      if (crossStoreParent) {
        cursor = crossStoreParent
        continue
      }
      const separator = cursor.indexOf('|')
      if (separator <= 0) {
        break
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cursor was built by workspaceIdentityOf(hostId, id).
      const cursorHostId = cursor.slice(0, separator) as ExecutionHostId
      const cursorId = cursor.slice(separator + 1)
      const parentId: string | null = worktreeLineageById?.[cursorId]?.parentWorktreeId ?? null
      cursor = parentId ? workspaceIdentityOf(cursorHostId, parentId) : null
    }
  }
  return included
}
