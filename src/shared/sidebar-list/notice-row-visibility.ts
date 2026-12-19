import type { Worktree } from '../worktree/types'

type NoticeMaps<Imported, Inbox> = {
  importedWorktreesByRepo: ReadonlyMap<string, Imported>
  newExternalWorktreesInboxByRepo: ReadonlyMap<string, Inbox>
}

function filterCandidates<Candidate>(
  source: ReadonlyMap<string, Candidate>,
  keep: (repoId: string) => boolean
): ReadonlyMap<string, Candidate> {
  let kept: Map<string, Candidate> | undefined
  for (const repoId of source.keys()) {
    if (keep(repoId)) {
      continue
    }
    kept ??= new Map(source)
    kept.delete(repoId)
  }
  return kept ?? source
}

/** A notice must not resurrect a project header whose own worktrees a filter hid (#74025). */
export function filterNoticesForVisibleProjects<Imported, Inbox>(
  worktrees: readonly Worktree[],
  worktreeMap: ReadonlyMap<string, Worktree>,
  notices: NoticeMaps<Imported, Inbox>
): NoticeMaps<Imported, Inbox> {
  const { importedWorktreesByRepo, newExternalWorktreesInboxByRepo } = notices
  if (importedWorktreesByRepo.size === 0 && newExternalWorktreesInboxByRepo.size === 0) {
    return notices
  }
  const visibleRepoIds = new Set<string>()
  for (let i = 0; i < worktrees.length; i += 1) {
    visibleRepoIds.add(worktrees[i].repoId)
  }
  let repoIdsWithWorktrees: Set<string> | undefined
  const keep = (repoId: string): boolean => {
    if (visibleRepoIds.has(repoId)) {
      return true
    }
    if (!repoIdsWithWorktrees) {
      repoIdsWithWorktrees = new Set<string>()
      for (const worktree of worktreeMap.values()) {
        repoIdsWithWorktrees.add(worktree.repoId)
      }
    }
    // Projects with no worktrees at all keep their notice; filtered-out projects keep nothing.
    return !repoIdsWithWorktrees.has(repoId)
  }
  return {
    importedWorktreesByRepo: filterCandidates(importedWorktreesByRepo, keep),
    newExternalWorktreesInboxByRepo: filterCandidates(newExternalWorktreesInboxByRepo, keep)
  }
}
