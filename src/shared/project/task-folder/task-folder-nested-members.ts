import { relativePathInsideRoot } from '../../file-access/cross-platform-path'
import type { TaskFolderMemberCheckout } from './task-folder-types'

/** True when the member's checkout sits strictly inside the anchor checkout (meta-repo layout). */
export function isTaskFolderNestedMember(
  anchorCheckoutPath: string,
  member: Pick<TaskFolderMemberCheckout, 'checkoutPath'>
): boolean {
  return (
    Boolean(anchorCheckoutPath) &&
    Boolean(relativePathInsideRoot(anchorCheckoutPath, member.checkoutPath))
  )
}

/** Nested layouts start agents in the anchor checkout so its CLAUDE.md/AGENTS.md load; flat layouts use the task root. */
export function resolveTaskFolderStartCwd(
  taskFolderRoot: string,
  members: readonly Pick<TaskFolderMemberCheckout, 'checkoutPath'>[] | undefined,
  anchorCheckoutPath: string | undefined
): string {
  return anchorCheckoutPath &&
    (members ?? []).some((member) => isTaskFolderNestedMember(anchorCheckoutPath, member))
    ? anchorCheckoutPath
    : taskFolderRoot
}
