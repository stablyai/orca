// Client-side folder workspace identity for a shared agent host (`shared-bot-<shareId>`):
// keeps the share row separate from a paired server reaching the same host without wire changes.
import { parseExecutionHostId } from '../../execution-host/execution-host'
import { parsePersonWorkspaceKey } from './person-workspace-key'
import { teammateViewKeyOf } from './teammate-view-owner-name'
import { folderWorkspaceKey, parseWorkspaceKey } from './workspace-scope'

const SHARED_FOLDER_PREFIX = 'shared~'
const SHARED_BOT_ENVIRONMENT_PREFIX = 'shared-bot-'
const SHARE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

export type ParsedSharedFolderWorkspaceId = { shareId: string; rawFolderId: string }

/** Parses `shared~<shareId>~<rawFolderId>`; null for any un-scoped or malformed folder id. */
export function parseSharedFolderWorkspaceId(
  id: string | null | undefined
): ParsedSharedFolderWorkspaceId | null {
  if (typeof id !== 'string' || !id.startsWith(SHARED_FOLDER_PREFIX)) {
    return null
  }
  const rest = id.slice(SHARED_FOLDER_PREFIX.length)
  const sep = rest.indexOf('~')
  if (sep <= 0) {
    return null
  }
  const shareId = rest.slice(0, sep)
  const rawFolderId = rest.slice(sep + 1)
  return rawFolderId && SHARE_ID_PATTERN.test(shareId) ? { shareId, rawFolderId } : null
}

export function isSharedFolderWorkspaceId(id: string | null | undefined): boolean {
  return parseSharedFolderWorkspaceId(id) !== null
}

/** Scopes a raw folder workspace id under `shareId` (idempotent when already scoped for `shareId`). */
export function sharedFolderWorkspaceId(shareId: string, rawFolderId: string): string {
  const parsed = parseSharedFolderWorkspaceId(rawFolderId)
  if (parsed?.shareId === shareId) {
    return rawFolderId
  }
  return `${SHARED_FOLDER_PREFIX}${shareId}~${parsed ? parsed.rawFolderId : rawFolderId}`
}

export function rawFolderWorkspaceIdOf(id: string): string {
  return parseSharedFolderWorkspaceId(id)?.rawFolderId ?? id
}

export function shareIdOfSharedHostEnvironment(
  environmentId: string | null | undefined
): string | null {
  if (
    typeof environmentId !== 'string' ||
    !environmentId.startsWith(SHARED_BOT_ENVIRONMENT_PREFIX)
  ) {
    return null
  }
  const shareId = environmentId.slice(SHARED_BOT_ENVIRONMENT_PREFIX.length)
  return SHARE_ID_PATTERN.test(shareId) ? shareId : null
}

export function shareIdOfSharedHostId(hostId: string | null | undefined): string | null {
  const parsed = parseExecutionHostId(hostId)
  return parsed?.kind === 'runtime' ? shareIdOfSharedHostEnvironment(parsed.environmentId) : null
}

/** Share id of a shared host selector (`shared-bot-<shareId>` or a shared-host `teammate-view:`). */
export function shareIdOfSharedSelector(selector: string | null | undefined): string | null {
  const direct = shareIdOfSharedHostEnvironment(selector)
  if (direct) {
    return direct
  }
  const viewKey = teammateViewKeyOf(selector)
  const ref = viewKey ? parsePersonWorkspaceKey(viewKey) : null
  return ref ? (parseSharedFolderWorkspaceId(ref.folderWorkspaceId)?.shareId ?? null) : null
}

export function scopeSharedFolderWorkspaceKey(shareId: string, workspaceKey: string): string {
  const scope = parseWorkspaceKey(workspaceKey)
  if (scope?.type !== 'folder') {
    return workspaceKey
  }
  const scoped = sharedFolderWorkspaceId(shareId, scope.folderWorkspaceId)
  return scoped === scope.folderWorkspaceId ? workspaceKey : folderWorkspaceKey(scoped)
}

export function unscopeSharedFolderWorkspaceKey(workspaceKey: string): string {
  const scope = parseWorkspaceKey(workspaceKey)
  const parsed =
    scope?.type === 'folder' ? parseSharedFolderWorkspaceId(scope.folderWorkspaceId) : null
  return parsed ? folderWorkspaceKey(parsed.rawFolderId) : workspaceKey
}
