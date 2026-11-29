import { normalizeRuntimePathForComparison } from '../../file-access/cross-platform-path'

/** Where relative paths in a chat resolve when its host runs it outside the workspace root (a
 *  sub-folder an adopted chat runs in, or an external workingDirectory); null for the workspace itself. */
export function nativeChatPathBase(
  workspacePath: string,
  launchDirectory: string | null | undefined
): string | null {
  if (!launchDirectory) {
    return null
  }
  return normalizeRuntimePathForComparison(workspacePath) ===
    normalizeRuntimePathForComparison(launchDirectory)
    ? null
    : launchDirectory
}
