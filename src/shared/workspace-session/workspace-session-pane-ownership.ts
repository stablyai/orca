/** Share persisted-pane/editor ownership across source export, destination validation and profile transfer. */
import type { SleepingAgentSessionRecord } from '../agent-session/lifecycle/agent-session-resume'
import type { TerminalPaneLayoutNode } from '../workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from './workspace-session-state-types'

// Split at the last colon like destination validation; prefix matching would accept keys it rejects.
export function paneBelongsToTabs(paneKey: string, tabIds: ReadonlySet<string>): boolean {
  const separator = paneKey.lastIndexOf(':')
  return separator > 0 && tabIds.has(paneKey.slice(0, separator))
}

export function paneBelongsToTerminalLayout(
  record: Pick<SleepingAgentSessionRecord, 'paneKey' | 'tabId'>,
  session: WorkspaceSessionState,
  terminalTabIds: ReadonlySet<string>
): boolean {
  const separator = record.paneKey.lastIndexOf(':')
  if (separator < 1) {
    return false
  }
  const tabId = record.paneKey.slice(0, separator)
  const leafId = record.paneKey.slice(separator + 1)
  if ((record.tabId !== undefined && record.tabId !== tabId) || !terminalTabIds.has(tabId)) {
    return false
  }
  return terminalLayoutContainsLeaf(session.terminalLayoutsByTabId[tabId]?.root, leafId)
}

export function terminalLayoutContainsLeaf(
  node: TerminalPaneLayoutNode | null | undefined,
  leafId: string
): boolean {
  if (!node) {
    return false
  }
  return node.type === 'leaf'
    ? node.leafId === leafId
    : terminalLayoutContainsLeaf(node.first, leafId) ||
        terminalLayoutContainsLeaf(node.second, leafId)
}

export function ownedEditorFileId(
  filePath: string,
  worktreeId: string,
  runtimeEnvironmentId: string | null | undefined
): string {
  const runtimeKey = runtimeEnvironmentId?.trim() || 'local'
  return `editor:${encodeURIComponent(worktreeId)}:${encodeURIComponent(runtimeKey)}:${encodeURIComponent(filePath)}`
}

/** Decode an `ownedEditorFileId` (`editor:<worktreeId>:<runtimeKey>:<filePath>`). */
export function parseOwnedEditorFileId(
  fileId: string
): { worktreeId: string; runtimeKey: string; filePath: string } | null {
  if (!fileId.startsWith('editor:')) {
    return null
  }
  const parts = fileId.slice('editor:'.length).split(':')
  if (parts.length !== 3) {
    return null
  }
  try {
    const [worktreeId, runtimeKey, filePath] = parts.map(decodeURIComponent)
    return worktreeId ? { worktreeId, runtimeKey, filePath } : null
  } catch {
    return null
  }
}

export function moveEditorFileId(
  fileId: string,
  oldWorktreeId: string,
  newWorktreeId: string,
  movePath: (filePath: string, runtimeKey: string) => string
): string {
  const owned = parseOwnedEditorFileId(fileId)
  if (!owned) {
    return movePath(fileId, 'local')
  }
  return owned.worktreeId === oldWorktreeId
    ? ownedEditorFileId(movePath(owned.filePath, owned.runtimeKey), newWorktreeId, owned.runtimeKey)
    : fileId
}

/** An open tab's moved ID; a bare path becomes owned, as another workspace may hold the bare new path. */
export function moveOpenEditorFileId(...args: Parameters<typeof moveEditorFileId>): string {
  const [fileId, , newWorktreeId] = args
  const moved = moveEditorFileId(...args)
  return moved === fileId || parseOwnedEditorFileId(moved)
    ? moved
    : ownedEditorFileId(moved, newWorktreeId, null)
}

/** A diff tab's ID; a window and main mint the same one so either open reuses the tab. */
export function diffEditorFileId(
  worktreeId: string,
  diffSource: string,
  relativePath: string,
  runtimeEnvironmentId: string | null | undefined
): string {
  const runtimeKey = runtimeEnvironmentId?.trim()
  return runtimeKey
    ? `editor-diff:${encodeURIComponent(worktreeId)}:${encodeURIComponent(runtimeKey)}:${encodeURIComponent(diffSource)}:${encodeURIComponent(relativePath)}`
    : `${worktreeId}::diff::${diffSource}::${relativePath}`
}

const SINGLE_FILE_DIFF_SOURCES: ReadonlySet<string> = new Set(['staged', 'unstaged'])

/** A staged or unstaged single-file diff id's parts, from either form `diffEditorFileId` mints; null
 *  for any other id (branch and commit diffs, owner-qualified ids), which no owner rewrite may touch. */
export function parseDiffEditorFileId(
  fileId: string,
  worktreeId: string
): { diffSource: string; relativePath: string } | null {
  if (fileId.includes('::owner::')) {
    return null
  }
  const legacy = `${worktreeId}::diff::`
  if (fileId.startsWith(legacy)) {
    const rest = fileId.slice(legacy.length)
    const at = rest.indexOf('::')
    const diffSource = rest.slice(0, at)
    return at > 0 && SINGLE_FILE_DIFF_SOURCES.has(diffSource)
      ? { diffSource, relativePath: rest.slice(at + 2) }
      : null
  }
  const parts = fileId.split(':')
  if (parts.length !== 5 || parts[0] !== 'editor-diff') {
    return null
  }
  try {
    const [, worktree, , diffSource, relativePath] = parts.map(decodeURIComponent)
    return worktree === worktreeId && SINGLE_FILE_DIFF_SOURCES.has(diffSource!)
      ? { diffSource: diffSource!, relativePath: relativePath! }
      : null
  } catch {
    return null
  }
}

/** The same diff's id under another owner (a paired desktop's environment, or none on its server). */
export function reownedDiffEditorFileId(
  fileId: string,
  worktreeId: string,
  runtimeEnvironmentId: string | null | undefined
): string {
  const parsed = parseDiffEditorFileId(fileId, worktreeId)
  return parsed
    ? diffEditorFileId(worktreeId, parsed.diffSource, parsed.relativePath, runtimeEnvironmentId)
    : fileId
}
