import { normalizeRuntimePathForComparison } from '../../file-access/cross-platform-path'
import type { WorktreeMeta } from '../../worktree/meta-types'

/** Start under the Git anchor only if all companions are linked there. */
export function resolveTaskFolderStartCwd(
  {
    taskFolderRoot,
    taskFolderMembers: members
  }: Pick<WorktreeMeta, 'taskFolderRoot' | 'taskFolderMembers'>,
  anchorPath: string
): string {
  if (!taskFolderRoot || !members || members.length < 2) {
    return taskFolderRoot ?? anchorPath
  }
  const [anchor, ...companions] = members
  return anchor.kind === 'git' &&
    normalizeRuntimePathForComparison(anchor.checkoutPath) ===
      normalizeRuntimePathForComparison(anchorPath) &&
    companions.every((member) => member.kind === 'git' && member.linkedInsideAnchor)
    ? anchorPath
    : taskFolderRoot
}
