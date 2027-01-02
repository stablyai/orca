type VmWorkspaceList = {
  truncated?: boolean
  worktrees: readonly { id: string; isMainWorktree?: boolean; removing?: boolean }[]
}

/** What a VM's own `worktree.list` still holds after these deletions; undefined when it can't prove the VM empty. */
export function vmWorkspacesLeft(
  list: VmWorkspaceList,
  deletedIds: ReadonlySet<string>
): string[] | undefined {
  const left = list.worktrees
    .filter(
      (worktree) =>
        worktree.isMainWorktree !== true &&
        worktree.removing !== true &&
        !deletedIds.has(worktree.id)
    )
    .map((worktree) => worktree.id)
  return left.length === 0 && list.truncated === true ? undefined : left
}
