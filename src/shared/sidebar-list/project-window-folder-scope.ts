import { getWorktreeExecutionHostId, type ExecutionHostId } from '../execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../folder-workspaces/folder-workspace-host-id'
import type { FolderWorkspace } from '../folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../project/groups/project-group-types'
import { workspaceIdentityOf } from '../window-ownership/window-claims'
import { filterFolderWorkspacesFromOtherDevices } from '../workspace-view/workspace-creator-visibility'
import { folderWorkspaceKey } from '../workspace/identity/workspace-scope'
import type { Worktree } from '../worktree/types'
import {
  filterFolderWorkspacesForVisibleHosts,
  filterProjectGroupsForVisibleHosts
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
/** True when a window scope uses its own bot-worker dedup instead of the global hidden-bot filter. */
export function shouldSkipBotHiddenFilter(scope: ProjectWindowScope | undefined): boolean {
  return (
    scope?.kind === 'tab' ||
    (scope?.kind === 'workspace' && Boolean(scope.botHomeIdentities?.length))
  )
}

export function resolveFeedFolderScope(args: {
  readonly projectWindowScope: ProjectWindowScope | undefined
  readonly folderWorkspaces: readonly FolderWorkspace[]
  readonly projectGroups: readonly ProjectGroup[]
  readonly botListedWorktreeIdentities: ReadonlySet<string> | undefined
  readonly visibleHostIdSet: ReadonlySet<ExecutionHostId> | null
  readonly defaultHostId: ExecutionHostId
  readonly hideWorkspacesFromOtherDevices: boolean
  readonly pairedDeviceIdsByEnvironment: ReadonlyMap<string, string>
}): {
  readonly visibleFolderWorkspaces: readonly FolderWorkspace[]
  readonly visibleProjectGroups: readonly ProjectGroup[]
} {
  const isTabScope = args.projectWindowScope?.kind === 'tab'
  const skipBotHiddenFilter = shouldSkipBotHiddenFilter(args.projectWindowScope)
  const scoped = scopeFolderWorkspacesForProjectWindow({
    scope: args.projectWindowScope,
    folderWorkspaces: args.folderWorkspaces,
    projectGroups: args.projectGroups
  })
  const filteredFolders = skipBotHiddenFilter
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
  return {
    visibleFolderWorkspaces:
      !isTabScope && args.hideWorkspacesFromOtherDevices
        ? filterFolderWorkspacesFromOtherDevices(hostVisible, args.pairedDeviceIdsByEnvironment)
        : hostVisible,
    visibleProjectGroups: args.projectWindowScope
      ? scoped.scopedProjectGroups
      : filterProjectGroupsForVisibleHosts(
          args.projectGroups,
          args.visibleHostIdSet,
          args.defaultHostId
        )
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

/** Build an identity predicate excluding a mixed window's bot-owned workers while keeping directly moved workspaces. */
export function createWindowBotClaimExcluder(
  scope: ProjectWindowScope,
  worktreeLineageById?: Readonly<Record<string, { readonly parentWorktreeId?: string | null }>>,
  lineageParentIdentities?: ReadonlyMap<string, string>
): ((identity: string) => boolean) | null {
  if (scope.kind !== 'workspace' || !scope.botHomeIdentities?.length) {
    return null
  }
  const botHomeIdentities = new Set(scope.botHomeIdentities)
  const targets = scope.workspaceTargets ?? [
    { hostId: scope.hostId, workspaceKey: scope.workspaceKey }
  ]
  const directWorkspaceIdentities = new Set(
    targets.map((target) => workspaceIdentityOf(target.hostId, target.workspaceKey))
  )
  return (identity: string) =>
    isOwnedByWindowBotClaim(
      identity,
      directWorkspaceIdentities,
      botHomeIdentities,
      worktreeLineageById,
      lineageParentIdentities
    )
}

/** True when a worktree belongs to a claimed bot home in this window and was not directly moved here. */
export function isOwnedByWindowBotClaim(
  identity: string,
  directWorkspaceIdentities: ReadonlySet<string>,
  botHomeIdentities: ReadonlySet<string>,
  worktreeLineageById?: Readonly<Record<string, { readonly parentWorktreeId?: string | null }>>,
  lineageParentIdentities?: ReadonlyMap<string, string>
): boolean {
  if (botHomeIdentities.size === 0 || directWorkspaceIdentities.has(identity)) {
    return false
  }
  let cursor: string | null = identity
  const seen = new Set<string>()
  while (cursor && !seen.has(cursor)) {
    if (directWorkspaceIdentities.has(cursor)) {
      return false
    }
    if (botHomeIdentities.has(cursor)) {
      return true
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
  return false
}
