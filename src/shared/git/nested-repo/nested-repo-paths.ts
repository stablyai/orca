/**
 * A nested repo (submodule or inner clone) is addressed by `repoSubpath`, its root relative to the
 * worktree, '/'-separated; '' or absent is the worktree's own repo.
 */

/**
 * `key` scoped to the nested repo, so the same oid or path in two repos stays distinct. Root keys
 * never start with `@` and the encoded subpath holds no `:`, so no root key can collide with it.
 */
export function nestedRepoKey(repoSubpath: string | undefined, key: string): string {
  return repoSubpath ? `@${encodeURIComponent(repoSubpath)}::${key}` : key
}

/** A repo-relative git path as a worktree-relative path. */
export function worktreeRelativeRepoPath(
  repoSubpath: string | undefined,
  repoPath: string
): string {
  return repoSubpath ? `${repoSubpath}/${repoPath}` : repoPath
}

/** Inverse of worktreeRelativeRepoPath: the git path inside the nested repo. */
export function repoRelativePath(repoSubpath: string | undefined, worktreePath: string): string {
  const prefix = repoSubpath ? `${repoSubpath}/` : ''
  return prefix && worktreePath.startsWith(prefix)
    ? worktreePath.slice(prefix.length)
    : worktreePath
}
