import type { WorktreeOccurrencePlan } from '../lineage/worktree-occurrence-plan'
import type { Worktree } from '../../worktree/types'
import { getWorktreeExecutionHostId } from '../../execution-host/execution-host'
import type { ExecutionHostId } from '../../execution-host/execution-host'
import { PINNED_GROUP_KEY } from './group-keys'
import { appendWorktreeRows } from './row-builders'
import type { RepoOfWorktree, Row } from '../row-types'

export function emitPinnedGroup(
  pinnedSectionWorktrees: Worktree[],
  repoOf: RepoOfWorktree,
  defaultHostId: ExecutionHostId,
  collapsedGroups: Set<string>,
  result: Row[],
  occurrencePlan: WorktreeOccurrencePlan<Worktree>,
  hostContextLabelByWorktreeIdentity?: ReadonlyMap<string, string>,
  // Group by Host: the host header stands in for the Pinned header and its metadata.
  withHeader = true
): void {
  if (pinnedSectionWorktrees.length === 0) {
    return
  }
  if (!withHeader) {
    appendWorktreeRows(result, repoOf, occurrencePlan, {
      collapsedGroups,
      groupDepth: 0,
      sectionKey: PINNED_GROUP_KEY,
      hostContextLabelByWorktreeIdentity
    })
    return
  }
  const hostWorktreeCounts = new Map<ExecutionHostId, number>()
  const hostWorktreeIds = new Map<ExecutionHostId, string[]>()
  for (const worktree of pinnedSectionWorktrees) {
    const hostId = getWorktreeExecutionHostId(worktree, repoOf(worktree), defaultHostId)
    hostWorktreeCounts.set(hostId, (hostWorktreeCounts.get(hostId) ?? 0) + 1)
    const hostIds = hostWorktreeIds.get(hostId) ?? []
    hostIds.push(worktree.id)
    hostWorktreeIds.set(hostId, hostIds)
  }

  result.push({
    type: 'header',
    key: PINNED_GROUP_KEY,
    count: pinnedSectionWorktrees.length,
    icon: { kind: 'pinned' },
    hostWorktreeCounts,
    hostWorktreeIds,
    worktreeIds: pinnedSectionWorktrees.map((worktree) => worktree.id)
  })
  if (collapsedGroups.has(PINNED_GROUP_KEY)) {
    return
  }

  appendWorktreeRows(result, repoOf, occurrencePlan, {
    collapsedGroups,
    groupDepth: 0,
    sectionKey: PINNED_GROUP_KEY,
    hostContextLabelByWorktreeIdentity
  })
}
