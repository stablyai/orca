import {
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '../../worktree/host-qualified-identity'
import { isPersonWorkspaceKey, physicalWorkspaceOf } from './person-workspace-key'

export type WorkspaceScope =
  | { type: 'worktree'; worktreeId: string }
  | { type: 'folder'; folderWorkspaceId: string }

export type WorkspaceKey = `worktree:${string}` | `folder:${string}`

export function worktreeWorkspaceKey(worktreeId: string): WorkspaceKey {
  return `worktree:${worktreeId}`
}

export function folderWorkspaceKey(folderWorkspaceId: string): WorkspaceKey {
  return `folder:${folderWorkspaceId}`
}

export function parseWorkspaceKey(value: string): WorkspaceScope | null {
  if (value.startsWith('worktree:')) {
    const worktreeId = value.slice('worktree:'.length)
    return worktreeId.length > 0 ? { type: 'worktree', worktreeId } : null
  }
  if (value.startsWith('folder:')) {
    const folderWorkspaceId = value.slice('folder:'.length)
    return folderWorkspaceId.length > 0 ? { type: 'folder', folderWorkspaceId } : null
  }
  return null
}

/** The folder workspace id a `folder:<id>` or `id:folder:<id>` selector names. */
export function folderIdOfSelector(selector: string): string | undefined {
  const parsed = parseWorkspaceKey(selector.startsWith('id:') ? selector.slice(3) : selector)
  return parsed?.type === 'folder' ? parsed.folderWorkspaceId : undefined
}

/** Strip WorkspaceKey or host-qualified visit-recency scope (ssh:target|repo::path); retain already-bare workspace IDs. */
export function normalizeWorkspaceSessionKeyToWorkspaceId(value: string): string {
  if (isWorktreeHostIdentity(value)) {
    return getWorktreeIdFromHostIdentity(value)
  }
  const scope = parseWorkspaceKey(value)
  return scope?.type === 'worktree' ? scope.worktreeId : value
}

export function isWorkspaceKey(value: string): value is WorkspaceKey {
  return parseWorkspaceKey(value) !== null
}

/** A sidebar row's workspace key: a folder row's id already is one. */
export function workspaceKeyOfRow(id: string): WorkspaceKey {
  return isWorkspaceKey(id) ? id : worktreeWorkspaceKey(id)
}

// Folder workspaces use the scoped active key; older worktree paths still use activeWorktreeId.
export function getActiveSidebarWorkspaceId(
  activeWorkspaceKey: string | null,
  activeWorktreeId: string | null
): string | null {
  const scope = activeWorkspaceKey
    ? parseWorkspaceKey(physicalWorkspaceOf(activeWorkspaceKey))
    : null
  if (scope?.type === 'folder') {
    return folderWorkspaceKey(scope.folderWorkspaceId)
  }
  if (scope?.type === 'worktree') {
    return scope.worktreeId
  }
  return activeWorktreeId ? physicalWorkspaceOf(activeWorktreeId) : null
}

/** The workspace id the window is displaying, keeping transient teammate views distinct from their Home. */
export function getLiveShownWorkspaceId(
  activeWorkspaceKey: string | null | undefined,
  activeWorktreeId: string | null | undefined
): string | null {
  const raw = activeWorkspaceKey ?? activeWorktreeId ?? null
  if (isPersonWorkspaceKey(raw)) {
    return raw
  }
  return getActiveSidebarWorkspaceId(activeWorkspaceKey ?? null, activeWorktreeId ?? null)
}
