import type { Repo } from '../../repository/repo-types'
import type { Worktree } from '../../worktree/types'
import { isRepoHiddenFromProjects } from '../../project/catalog/hidden-projects'
import {
  isDefaultBranchWorkspace,
  isFolderRootWorkspace
} from '../../worktree/visibility/workspace-kinds'
import { isWorkspaceOwnedBySomeoneElse } from '../../workspace-view/workspace-creator-visibility'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import {
  getRepoExecutionHostIdOrDefault,
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'

/**
 * Default-branch checkouts the row filters dropped; they hold their project's chats, so their
 * activity still ranks it. Only a listed registration's own host counts: a copy of the same
 * project on a host the view leaves out must not reorder it.
 */
export function getHiddenMainCheckouts({
  repos,
  worktreesByRepo,
  visibleWorktrees,
  repoOf,
  defaultHostId,
  hiddenDevices,
  botListed,
  isDefaultBranch = isDefaultBranchWorkspace,
  isFolderRoot = isFolderRootWorkspace
}: {
  /** The listed registrations, one per shown host. */
  repos: readonly Repo[]
  worktreesByRepo: Readonly<Record<string, readonly Worktree[] | undefined>>
  visibleWorktrees: readonly Worktree[]
  /** The checkout's own registration; two hosts can share a repo id. */
  repoOf: (worktree: Worktree) => Repo | undefined
  defaultHostId: ExecutionHostId
  /** Set while "Hide workspaces from other devices" is on: their activity stays hidden too. */
  hiddenDevices: ReadonlyMap<string, string> | undefined
  /** Checkouts a Bots section lists instead of their project. */
  botListed: ReadonlySet<string> | undefined
  isDefaultBranch?: (worktree: Worktree, repo: Repo) => boolean
  isFolderRoot?: (worktree: Worktree, repo: Repo) => boolean
}): Worktree[] {
  if (repos.length === 0) {
    return []
  }
  // Host-qualified: the same id can be shown on one host and hidden on another.
  const visible = new Set(visibleWorktrees.map(getWorktreeHostIdentity))
  return repos.flatMap((repo) => {
    if (isRepoHiddenFromProjects(repo)) {
      return []
    }
    const repoHostId = getRepoExecutionHostIdOrDefault(repo, defaultHostId)
    return (
      worktreesByRepo[repo.id]?.filter(
        (worktree) =>
          (isDefaultBranch(worktree, repo) || isFolderRoot(worktree, repo)) &&
          getWorktreeExecutionHostId(worktree, repoOf(worktree), defaultHostId) === repoHostId &&
          !visible.has(getWorktreeHostIdentity(worktree)) &&
          !botListed?.has(getWorktreeHostIdentity(worktree)) &&
          !(hiddenDevices && isWorkspaceOwnedBySomeoneElse(worktree, hiddenDevices))
      ) ?? []
    )
  })
}
