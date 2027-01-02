import type { Repo } from '../../repository/repo-types'
import type { ProjectOrderBy } from '../../ui-chrome/ui-chrome-types'
import type { WorkspaceStatusDefinition, Worktree } from '../../worktree/types'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import {
  getWorkspaceStatus,
  getWorkspaceStatusGroupKey
} from '../../workspace/status/workspace-statuses'
import {
  getFolderWorkspaceLaneKey,
  type RenderableFolderWorkspace
} from '../folders/folder-workspace-lanes'
import { DONE_STATUS_ID, sortDoneLane } from '../sorting/done-lane-recency'
import { PR_GROUP_ORDER, getPRLaneKey } from '../../workspace-view/workspace-pr-groups'
import { NO_ISSUE_GROUP_KEY, getWorktreeIssueGroupInfo } from './issue-group-key'
import type { OrderedGroupEntry, WorktreeGroupEntry } from './worktree-group-entry'
import { buildProjectSections, type ProjectGroupingIndex } from './project-section-grouping'
import { orderProjectSections } from './project-section-order'
import type {
  ImportedWorktreesCardCandidate,
  NewExternalWorktreesInboxCandidate,
  PendingCreationRef,
  SidebarPRGroupReader,
  WorktreeGroupBy
} from '../row-types'

const EMPTY_NOTICE_REPOS: readonly (readonly [string, Repo])[] = []

/** A repo id keeps one registration for every host, but an empty project's header must act on the listed one. */
function withPlaceholderRegistrations(
  repoMap: Map<string, Repo>,
  placeholderRepos: ReadonlyMap<string, Repo>
): Map<string, Repo> {
  for (const [repoId, repo] of placeholderRepos) {
    if (repoMap.get(repoId) !== repo) {
      return new Map([...repoMap, ...placeholderRepos])
    }
  }
  return repoMap
}

export function buildOrderedGroups(args: {
  groupBy: WorktreeGroupBy
  naturalWorktrees: readonly Worktree[]
  repoMap: Map<string, Repo>
  prGroupOf: SidebarPRGroupReader
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  doneLaneOrder?: readonly string[]
  projectIndex: ProjectGroupingIndex | null
  displayRootByIdentity?: ReadonlyMap<string, Worktree>
  placeholderRepos: ReadonlyMap<string, Repo>
  importedWorktreesByRepo: ReadonlyMap<string, ImportedWorktreesCardCandidate>
  newExternalWorktreesInboxByRepo: ReadonlyMap<string, NewExternalWorktreesInboxCandidate>
  pendingByRepo: ReadonlyMap<string, PendingCreationRef[]>
  repoOrder: Map<string, number> | undefined
  projectOrderBy: ProjectOrderBy
  folderWorkspaces?: readonly RenderableFolderWorkspace[]
  activityOnlyWorktrees?: readonly Worktree[]
}): OrderedGroupEntry[] {
  const {
    groupBy,
    naturalWorktrees,
    repoMap,
    prGroupOf,
    workspaceStatuses,
    doneLaneOrder,
    projectIndex,
    displayRootByIdentity,
    placeholderRepos,
    importedWorktreesByRepo,
    newExternalWorktreesInboxByRepo,
    pendingByRepo,
    repoOrder,
    projectOrderBy,
    folderWorkspaces = []
  } = args

  if (groupBy === 'repo') {
    let noticeRepos: readonly (readonly [string, Repo])[] = EMPTY_NOTICE_REPOS
    if (importedWorktreesByRepo.size > 0 || newExternalWorktreesInboxByRepo.size > 0) {
      const pairs: (readonly [string, Repo])[] = []
      for (const candidate of importedWorktreesByRepo.values()) {
        pairs.push([candidate.repo.id, candidate.repo])
      }
      for (const candidate of newExternalWorktreesInboxByRepo.values()) {
        pairs.push([candidate.repo.id, candidate.repo])
      }
      noticeRepos = pairs
    }
    // Shared with paired-phone Project sections.
    return buildProjectSections({
      items: naturalWorktrees,
      repoIdOf: (worktree) => worktree.repoId,
      displayRepoIdOf: (worktree) =>
        (displayRootByIdentity?.get(getWorktreeHostIdentity(worktree)) ?? worktree).repoId,
      repoMap: withPlaceholderRegistrations(repoMap, placeholderRepos),
      projectIndex,
      placeholderRepoIds: placeholderRepos.keys(),
      noticeRepos,
      pendingRepoIds: pendingByRepo.keys(),
      repoOrder,
      projectOrderBy,
      activityOnlyItems: args.activityOnlyWorktrees
    })
  }

  // Section emitters/clients supply status and PR labels.
  const grouped = new Map<string, WorktreeGroupEntry>()
  for (const w of naturalWorktrees) {
    let key: string
    let label = ''
    if (groupBy === 'workspace-status') {
      key = getWorkspaceStatusGroupKey(getWorkspaceStatus(w, workspaceStatuses))
    } else if (groupBy === 'issue') {
      const info = getWorktreeIssueGroupInfo(w)
      key = info.key
      label = info.label
    } else {
      key = getPRLaneKey(prGroupOf(w))
    }
    if (!grouped.has(key)) {
      grouped.set(key, { label, items: [], repo: undefined, repoIds: new Set() })
    }
    const group = grouped.get(key)!
    if (groupBy === 'issue' && label && label.length > group.label.length) {
      group.label = label
    }
    group.items.push(w)
    group.repoIds.add(w.repoId)
  }
  if (groupBy === 'workspace-status' && doneLaneOrder?.length) {
    sortDoneLane(
      grouped.get(getWorkspaceStatusGroupKey(DONE_STATUS_ID))?.items ?? [],
      doneLaneOrder
    )
  }
  // Folder workspaces bypass the worktree loop; create their lanes even when they are the only occupants (#15362).
  for (const pair of folderWorkspaces) {
    const key = getFolderWorkspaceLaneKey(pair, groupBy, workspaceStatuses)
    if (!grouped.has(key)) {
      grouped.set(key, {
        label: '',
        items: [],
        repo: undefined,
        repoIds: new Set()
      })
    }
    const group = grouped.get(key)!
    group.folderWorkspaces ??= []
    group.folderWorkspaces.push(pair)
  }
  const orderedGroups: OrderedGroupEntry[] = []
  if (groupBy === 'issue') {
    const entries = [...grouped.entries()].sort(([keyA, groupA], [keyB, groupB]) => {
      if (keyA === NO_ISSUE_GROUP_KEY) {
        return 1
      }
      if (keyB === NO_ISSUE_GROUP_KEY) {
        return -1
      }
      return groupA.label.localeCompare(groupB.label, undefined, { numeric: true })
    })
    for (const entry of entries) {
      orderedGroups.push(entry)
    }
  } else if (groupBy === 'pr-status') {
    for (const prGroup of PR_GROUP_ORDER) {
      const key = `pr:${prGroup}`
      const group = grouped.get(key)
      if (group) {
        orderedGroups.push([key, group])
      }
    }
  } else if (groupBy === 'workspace-status') {
    // Status grouping is opt-in; omit empty sidebar lanes while the board keeps all drag targets.
    for (const status of workspaceStatuses) {
      const key = getWorkspaceStatusGroupKey(status.id)
      const group = grouped.get(key)
      if (group) {
        orderedGroups.push([key, group])
      }
    }
  } else {
    const entries = orderProjectSections(grouped, repoMap, repoOrder, projectOrderBy)
    // Imported repo counts can exceed V8’s argument limit for push(...entries).
    for (const entry of entries) {
      orderedGroups.push(entry)
    }
  }
  return orderedGroups
}
