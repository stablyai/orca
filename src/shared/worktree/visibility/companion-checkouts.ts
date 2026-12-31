import type { Worktree } from '../types'

function normalizeWorktreePathKey(hostId: string | undefined, worktreePath: string): string {
  let normalized = worktreePath.includes('\\') ? worktreePath.replaceAll('\\', '/') : worktreePath
  if (normalized.endsWith('/')) {
    normalized = normalized.replace(/\/+$/, '')
  }
  const canonical =
    normalized.length >= 3 &&
    normalized.charCodeAt(1) === 58 &&
    normalized.charCodeAt(2) === 47 &&
    ((normalized.charCodeAt(0) >= 65 && normalized.charCodeAt(0) <= 90) ||
      (normalized.charCodeAt(0) >= 97 && normalized.charCodeAt(0) <= 122))
      ? normalized.toLowerCase()
      : normalized
  return `${hostId ?? 'local'}::${canonical}`
}

/** Drops the checkouts a listed multi-repo workspace holds of other repositories. */
export function withoutCompanionCheckouts<
  T extends Pick<Worktree, 'hostId' | 'path' | 'taskFolderMembers'>
>(rows: readonly T[]): readonly T[] {
  let companionKeys: Set<string> | undefined
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    const members = row.taskFolderMembers
    if (!members) {
      continue
    }
    const anchorKey = normalizeWorktreePathKey(row.hostId, row.path)
    for (let j = 0; j < members.length; j += 1) {
      const { checkoutPath, sourcePath } = members[j]
      if (!checkoutPath || checkoutPath === sourcePath) {
        continue
      }
      const memberKey = normalizeWorktreePathKey(row.hostId, checkoutPath)
      if (memberKey !== anchorKey) {
        ;(companionKeys ??= new Set()).add(memberKey)
      }
    }
  }
  return !companionKeys || companionKeys.size === 0
    ? rows
    : rows.filter((row) => !companionKeys.has(normalizeWorktreePathKey(row.hostId, row.path)))
}
