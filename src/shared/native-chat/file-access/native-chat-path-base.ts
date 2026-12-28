import { relativePathInsideRoot } from '../../file-access/cross-platform-path'

/** Where relative paths in a chat resolve when its host runs it in a workspace sub-folder (a
 *  conversation adopted from one) or a multi-repo Task Folder root; null for the workspace itself
 *  or an unrelated folder as written. File operations stay addressed from the workspace, which
 *  paired hosts resolve paths under. */
export function nativeChatPathBase(
  workspacePath: string,
  launchDirectory: string | null | undefined,
  taskFolderRoot?: string | null
): string | null {
  const trimmedTaskFolderRoot = taskFolderRoot?.trim() || null
  const taskFolderParent =
    trimmedTaskFolderRoot && relativePathInsideRoot(trimmedTaskFolderRoot, workspacePath)
      ? trimmedTaskFolderRoot
      : null
  const effectiveRoot = taskFolderParent ?? workspacePath
  if (launchDirectory && relativePathInsideRoot(effectiveRoot, launchDirectory)) {
    return launchDirectory
  }
  return taskFolderParent
}
