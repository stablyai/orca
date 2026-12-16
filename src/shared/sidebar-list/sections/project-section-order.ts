// Labels and order of the desktop sidebar's project sections, shared so the paired phone matches.
import type { ProjectSectionEntry, ProjectSectionRepo } from './project-section-grouping'
import {
  getRepoDisplayLabelKey,
  getRepoDisplayLabelsByPath
} from '../../repository/appearance/repo-display-labels'
import type { ProjectOrderBy } from '../../ui-chrome/ui-chrome-types'
import { compareCodePoints, compareSidebarText } from '../sorting/text-order'

export type ActivityItem = { lastActivityAt?: number }

// Disambiguate each section’s own label, never its anchor checkout’s name: filtering checkout rows previously renamed
// project headers (#16127). Path suffixes still resolve genuinely identical labels.
export function withRepoSectionDisplayLabels<
  E extends ProjectSectionEntry<ActivityItem, ProjectSectionRepo>
>(entries: readonly [string, E][]): [string, E][] {
  const labelItems: (ProjectSectionRepo & { displayName: string })[] = []
  for (let i = 0; i < entries.length; i += 1) {
    const group = entries[i][1]
    if (group.repo) {
      labelItems.push({ ...group.repo, displayName: group.label })
    }
  }
  if (labelItems.length === 0) {
    return [...entries]
  }
  const labelsByPath = getRepoDisplayLabelsByPath(labelItems)
  const result: [string, E][] = []
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]
    const group = entry[1]
    if (!group.repo) {
      result.push([entry[0], group])
      continue
    }
    const nextLabel = labelsByPath.get(getRepoDisplayLabelKey(group.repo)) ?? group.label
    result.push([entry[0], nextLabel === group.label ? group : { ...group, label: nextLabel }])
  }
  return result
}

/** Visible activity always beats placeholder addedAt; within each tier, newest timestamps rank first. */
type RecentRank = { hasActivity: boolean; ts: number }

export function recentRankForEntry(
  entry: readonly [string, ProjectSectionEntry<ActivityItem, ProjectSectionRepo>]
): RecentRank {
  let max = Number.NEGATIVE_INFINITY
  for (const worktree of entry[1].activityItems ?? entry[1].items) {
    // Why: phone rows from older hosts may omit the timestamp; the desktop's always carry one.
    if ((worktree.lastActivityAt ?? Number.NEGATIVE_INFINITY) > max) {
      max = worktree.lastActivityAt ?? max
    }
  }
  if (max !== Number.NEGATIVE_INFINITY) {
    // Use timestamps because incoming rows are no longer presorted once project order is independent of workspace sort.
    return { hasActivity: true, ts: max }
  }
  const addedAt = entry[1].repo?.addedAt
  return {
    hasActivity: false,
    ts: typeof addedAt === 'number' ? addedAt : Number.NEGATIVE_INFINITY
  }
}

export function createRecentRankLookup<
  T extends readonly [string, ProjectSectionEntry<ActivityItem, ProjectSectionRepo>]
>(): (entry: T) => RecentRank {
  const ranks = new Map<T, RecentRank>()
  return (entry) => {
    const existing = ranks.get(entry)
    if (existing) {
      return existing
    }
    const rank = recentRankForEntry(entry)
    ranks.set(entry, rank)
    return rank
  }
}

export function compareRecentRank(a: RecentRank, b: RecentRank): number {
  if (a.hasActivity !== b.hasActivity) {
    return a.hasActivity ? -1 : 1
  }
  return b.ts - a.ts
}

function manualRankForEntry(
  entry: readonly [string, ProjectSectionEntry<ActivityItem, ProjectSectionRepo>],
  repoOrder: ReadonlyMap<string, number> | undefined
): number {
  if (!repoOrder) {
    return Number.POSITIVE_INFINITY
  }
  const repoIds = entry[1].repoIds
  if (repoIds.size === 0) {
    const key = entry[0]
    const repoId = key.startsWith('repo:') ? key.slice('repo:'.length) : key
    return repoOrder.get(repoId) ?? Number.POSITIVE_INFINITY
  }
  let rank = Number.POSITIVE_INFINITY
  for (const repoId of repoIds) {
    const repoRank = repoOrder.get(repoId)
    if (repoRank !== undefined && repoRank < rank) {
      rank = repoRank
    }
  }
  return rank
}

export function getManualOrderAnchorRepo<R extends ProjectSectionRepo>(
  group: ProjectSectionEntry<unknown, R>,
  repoMap: ReadonlyMap<string, R>,
  repoOrder: ReadonlyMap<string, number> | undefined
): R | undefined {
  let anchor = group.repo
  let anchorRank = anchor ? (repoOrder?.get(anchor.id) ?? Number.POSITIVE_INFINITY) : undefined
  for (const repoId of group.repoIds) {
    const repo = repoMap.get(repoId)
    if (!repo) {
      continue
    }
    const rank = repoOrder?.get(repoId) ?? Number.POSITIVE_INFINITY
    if (!anchor || rank < (anchorRank ?? Number.POSITIVE_INFINITY)) {
      anchor = repo
      anchorRank = rank
    }
  }
  return anchor
}

export function compareProjectEntries<
  T extends readonly [string, ProjectSectionEntry<ActivityItem, ProjectSectionRepo>]
>(
  a: T,
  b: T,
  mode: ProjectOrderBy,
  manualRank: (entry: T) => number,
  rankForEntry: (entry: T) => RecentRank = recentRankForEntry
): number {
  const pa = a[1].projectPreference
  const pb = b[1].projectPreference
  const pinned = Number(pb?.pinned === true) - Number(pa?.pinned === true)
  if (pinned) {
    return pinned
  }
  const byName = () => compareSidebarText(a[1].label, b[1].label) || compareCodePoints(a[0], b[0])
  if (mode === 'name') {
    return byName()
  }
  if (mode === 'frequent') {
    const count = (pb?.openCount ?? 0) - (pa?.openCount ?? 0)
    if (count) {
      return count
    }
  }
  if (mode === 'recent' || mode === 'frequent') {
    const personalTier = Number(pb !== undefined) - Number(pa !== undefined)
    if (mode === 'recent' && personalTier) {
      return personalTier
    }
    if (pa !== undefined || pb !== undefined || mode === 'frequent') {
      const recent = (pb?.lastOpenedAt ?? 0) - (pa?.lastOpenedAt ?? 0)
      if (recent) {
        return recent
      }
      if (mode === 'frequent' && ((pa?.openCount ?? 0) > 0 || (pb?.openCount ?? 0) > 0)) {
        return byName()
      }
    } else {
      const recent = compareRecentRank(rankForEntry(a), rankForEntry(b))
      if (recent) {
        return recent
      }
    }
  }
  const rankA = manualRank(a)
  const rankB = manualRank(b)
  return (rankA === rankB ? 0 : rankA - rankB) || byName()
}

export function sortProjectEntries<
  T extends readonly [string, ProjectSectionEntry<ActivityItem, ProjectSectionRepo>]
>(
  entries: T[],
  projectOrderBy: ProjectOrderBy,
  repoOrder: ReadonlyMap<string, number> | undefined
): T[] {
  if (
    projectOrderBy === 'manual' &&
    !repoOrder &&
    !entries.some(([, group]) => group.projectPreference?.pinned)
  ) {
    return entries
  }
  const rankForEntry = createRecentRankLookup<T>()
  const encounter = new Map(entries.map((entry, index) => [entry, index]))
  return [...entries].sort((a, b) =>
    compareProjectEntries(
      a,
      b,
      projectOrderBy,
      (entry) =>
        repoOrder
          ? manualRankForEntry(entry, repoOrder)
          : (encounter.get(entry) ?? Number.POSITIVE_INFINITY),
      rankForEntry
    )
  )
}

/** Anchor headers on the leading manual repo so dragging/actions and row sorting share the persisted ordering source. */
export function orderProjectSections<
  R extends ProjectSectionRepo,
  E extends ProjectSectionEntry<ActivityItem, R>
>(
  sections: ReadonlyMap<string, E>,
  repoMap: ReadonlyMap<string, R>,
  repoOrder: ReadonlyMap<string, number> | undefined,
  projectOrderBy: ProjectOrderBy
): [string, E][] {
  for (const section of sections.values()) {
    section.repo = getManualOrderAnchorRepo(section, repoMap, repoOrder)
  }
  // Project header order is independent of workspace sortBy.
  return sortProjectEntries(
    withRepoSectionDisplayLabels(Array.from(sections.entries())),
    projectOrderBy,
    repoOrder
  )
}

/** Each repo id's rank in catalog order; the first occurrence wins across hosts. */
export function getLogicalRepoOrderRankById(
  orderedRepoIds: readonly string[]
): Map<string, number> {
  const rankById = new Map<string, number>()
  for (let index = 0; index < orderedRepoIds.length; index += 1) {
    const repoId = orderedRepoIds[index]
    // Shared logical project IDs anchor to first occurrence, independent of host load order.
    if (!rankById.has(repoId)) {
      rankById.set(repoId, index)
    }
  }
  return rankById
}
