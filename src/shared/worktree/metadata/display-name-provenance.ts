import { getRuntimePathBasename } from '../../file-access/cross-platform-path'
import { localBranchName } from '../../git/refs/local-branch-name'

/** A rename with text pins the label; empty text returns it to automatic (branch-derived). */
export function displayNameUpdatePinsLabel(displayName: string | undefined): boolean {
  return Boolean(displayName?.trim())
}

/** The label an unpinned workspace shows: its branch, else its project's name, else its folder. */
export function automaticWorktreeDisplayName(args: {
  branch: string
  projectName: string | undefined
  path: string
}): string {
  return localBranchName(args.branch) || args.projectName || getRuntimePathBasename(args.path)
}
