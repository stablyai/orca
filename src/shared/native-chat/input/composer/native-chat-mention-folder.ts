import {
  isRuntimePathAbsolute,
  relativePathInsideRoot
} from '../../../file-access/cross-platform-path'
import { formatNativeChatFileReference } from './agent-image-paste'

/** Read a workspace-relative pick from the chat's subfolder; external absolute picks stay intact. */
export function mentionPathFromChatFolder(path: string, folder: string): string {
  // Open editor tabs can live outside the workspace; an absolute reference already names its file.
  if (isRuntimePathAbsolute(path)) {
    return path
  }
  const from = folder.split('/')
  const to = path.split('/')
  let shared = 0
  // The last segment is the file (or a folder's trailing ''), never a shared directory.
  while (shared < from.length && shared < to.length - 1 && from[shared] === to[shared]) {
    shared++
  }
  return `${'../'.repeat(from.length - shared)}${to.slice(shared).join('/')}` || './'
}

/** The `@` reference for a picked file in a chat its host runs in `launchDirectory`;
 *  undefined when that folder is the workspace itself or outside it, keeping the default. */
export function chatFolderFileReference(
  path: string,
  workspacePath: string,
  launchDirectory: string
): string | undefined {
  const folder = relativePathInsideRoot(workspacePath, launchDirectory)
  return folder ? formatNativeChatFileReference(mentionPathFromChatFolder(path, folder)) : undefined
}
