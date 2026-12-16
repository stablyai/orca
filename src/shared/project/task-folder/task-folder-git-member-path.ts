import { relativePathInsideRoot } from '../../file-access/cross-platform-path'
import type { TaskFolderMemberCheckout } from './task-folder-types'

/** The Git member checkout holding `filePath`, and the path inside it; the deepest checkout wins. */
export function findTaskFolderGitMemberForPath(
  members: readonly TaskFolderMemberCheckout[] | undefined,
  filePath: string
): { checkoutPath: string; relativePath: string } | null {
  let match: { checkoutPath: string; relativePath: string } | null = null
  for (const member of members ?? []) {
    if (
      member.kind !== 'git' ||
      (match && match.checkoutPath.length >= member.checkoutPath.length)
    ) {
      continue
    }
    const relativePath = relativePathInsideRoot(member.checkoutPath, filePath)
    if (relativePath) {
      match = { checkoutPath: member.checkoutPath, relativePath }
    }
  }
  return match
}
