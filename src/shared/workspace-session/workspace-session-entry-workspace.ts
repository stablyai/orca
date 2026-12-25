import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../workspace/identity/workspace-scope'
import type { WorkspaceSessionFieldOwnership } from './workspace-session-host-field-ownership'
import { isWorkspaceSessionRecord, worktreeIdForPaneKey } from './workspace-session-host-records'
import { parseOwnedEditorFileId } from './workspace-session-pane-ownership'

export type SessionEntryOwnerIndex = {
  worktreeIdByTabId: ReadonlyMap<string, string>
  worktreeIdByFileId: ReadonlyMap<string, string>
}

function recordWorktreeId(entry: unknown): string | undefined {
  return isWorkspaceSessionRecord(entry) && typeof entry.worktreeId === 'string'
    ? entry.worktreeId
    : undefined
}

/** The workspace one entry of a keyed session field belongs to, read the way its field's ownership
 *  says; undefined when the entry names none (an orphan). Host-qualified keys name their workspace. */
export function sessionEntryWorkspaceId(
  ownership: WorkspaceSessionFieldOwnership,
  key: string,
  entry: unknown,
  index: SessionEntryOwnerIndex
): string | undefined {
  switch (ownership) {
    case 'worktreeKeyed':
    case 'worktreeArray':
      return normalizeWorkspaceSessionKeyToWorkspaceId(key)
    case 'tabKeyed':
      return index.worktreeIdByTabId.get(key)
    case 'fileKeyed':
      return parseOwnedEditorFileId(key)?.worktreeId ?? index.worktreeIdByFileId.get(key)
    case 'browserWorkspaceKeyed':
      return Array.isArray(entry) ? recordWorktreeId(entry[0]) : undefined
    case 'sleepingAgentKeyed':
    case 'surfaceTombstoneKeyed':
      return recordWorktreeId(entry)
    case 'paneKeyed':
      return worktreeIdForPaneKey(index.worktreeIdByTabId, key)
    case 'global':
    case 'hostPrivate':
      return undefined
  }
}
