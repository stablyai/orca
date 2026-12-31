import type { Repo } from '../../repository/repo-types'
import type { ProjectOrderBy } from '../../ui-chrome/ui-chrome-types'
import type { WorkspaceStatusDefinition, Worktree } from '../../worktree/types'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import {
  getWorkspaceStatus,
  getWorkspaceStatusGroupKey
} from '../../workspace/status/workspace-statuses'
import {
  getFolderWorkspaceLaneKeys,
  type RenderableFolderWorkspace
} from '../folders/folder-workspace-lanes'
import { DONE_STATUS_ID, sortDoneLane } from '../sorting/done-lane-recency'
import { PR_GROUP_ORDER, getPRLaneKey } from '../../workspace-view/workspace-pr-groups'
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
import { getTagSections, sortTagEntries, type TaggedSection } from './tag-groups'
import { DEFAULT_TAG_SECTION_ORDER, type TagSectionOrder } from './tag-section-order'

export type { TagSectionOrder } from './tag-section-order'
import { preferTagSpelling } from '../../worktree/metadata/worktree-tags'

function getFolderTagLaneLabel(key: string, pair: RenderableFolderWorkspace): string {
  return getTagSections(pair.folderWorkspace).find((section) => section.key === key)?.label ?? ''
}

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
  tagOrder?: TagSectionOrder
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
    tagOrder = DEFAULT_TAG_SECTION_ORDER,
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

  // Section emitters/clients supply status and PR labels; tag mode renders a workspace once per tag.
  const getSections = (w: Worktree): TaggedSection[] =>
    groupBy === 'tag'
      ? getTagSections(w)
      : [
          {
            key:
              groupBy === 'workspace-status'
                ? getWorkspaceStatusGroupKey(getWorkspaceStatus(w, workspaceStatuses))
                : getPRLaneKey(prGroupOf(w)),
            label: ''
          }
        ]

  const grouped = new Map<string, WorktreeGroupEntry>()
  for (const w of naturalWorktrees) {
    for (const { key, label } of getSections(w)) {
      if (!grouped.has(key)) {
        grouped.set(key, { label, items: [], repo: undefined, repoIds: new Set() })
      }
      const group = grouped.get(key)!
      if (groupBy === 'tag') {
        // Why: spellings of one tag differ per workspace; the header must not follow sort order.
        group.label = preferTagSpelling(group.label, label)
      }
      group.items.push(w)
      group.repoIds.add(w.repoId)
    }
  }
  if (groupBy === 'workspace-status' && doneLaneOrder?.length) {
    sortDoneLane(
      grouped.get(getWorkspaceStatusGroupKey(DONE_STATUS_ID))?.items ?? [],
      doneLaneOrder
    )
  }
  // Folder workspaces bypass the worktree loop; create their lanes even when they are the only occupants (#15362).
  for (const pair of folderWorkspaces) {
    for (const key of getFolderWorkspaceLaneKeys(pair, groupBy, workspaceStatuses)) {
      if (!grouped.has(key)) {
        grouped.set(key, {
          label: groupBy === 'tag' ? getFolderTagLaneLabel(key, pair) : '',
          items: [],
          repo: undefined,
          repoIds: new Set()
        })
      }
      const group = grouped.get(key)!
      if (groupBy === 'tag') {
        group.label = preferTagSpelling(group.label, getFolderTagLaneLabel(key, pair))
      }
      group.folderWorkspaces ??= []
      group.folderWorkspaces.push(pair)
    }
  }
  const orderedGroups: OrderedGroupEntry[] = []
  if (groupBy === 'pr-status') {
    for (const prGroup of PR_GROUP_ORDER) {
      const key = `pr:${prGroup}`
      const group = grouped.get(key)
      if (group) {
        orderedGroups.push([key, group])
      }
    }
  } else if (groupBy === 'tag') {
    for (const entry of sortTagEntries(
      Array.from(grouped.entries()),
      tagOrder.by,
      tagOrder.manual
    )) {
      orderedGroups.push(entry)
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
