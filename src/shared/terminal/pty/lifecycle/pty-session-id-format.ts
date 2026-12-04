/** Share minted-session parsing across main/renderer hydration and memory attribution; divergent copies caused REMOTE mislabels. */

import { parseWorkspaceKey } from '../../../workspace/identity/workspace-scope'
import { isPersonWorkspaceKey } from '../../../workspace/identity/person-workspace-key'
import { parseAppSshPtyId } from '../../../remote-runtime/ssh/ssh-pty-id'

export const PTY_SESSION_ID_SEPARATOR = '@@'
export const WORKTREE_ID_SEPARATOR = '::'

/** Saved local bindings may be qualified by a newer build; provider/history IDs stay raw. */
export function decodeSavedLocalPtyId(sessionId: string): string {
  return sessionId.startsWith('local|') && sessionId.length > 'local|'.length
    ? sessionId.slice('local|'.length)
    : sessionId
}

/** Require @@ plus a valid Git/folder workspace identity; arbitrary UUIDs must not invent memory owners. Return null for unminted IDs. */
export function parsePtySessionId(appPtyId: string): { worktreeId: string | null } {
  // An SSH host's terminal carries its host's own id inside (`ssh:<conn>@@<id>`); that id is minted.
  const sessionId = parseAppSshPtyId(appPtyId)?.relayPtyId ?? appPtyId
  const idx = sessionId.lastIndexOf(PTY_SESSION_ID_SEPARATOR)
  if (idx <= 0) {
    return { worktreeId: null }
  }
  const candidate = sessionId.slice(0, idx)
  // A teammate's own workspace in a shared agent's Home names its terminals as a folder does.
  if (parseWorkspaceKey(candidate)?.type === 'folder' || isPersonWorkspaceKey(candidate)) {
    return { worktreeId: candidate }
  }
  // Empty halves around :: must not invent owners for memory attribution.
  const sepIdx = candidate.indexOf(WORKTREE_ID_SEPARATOR)
  if (sepIdx <= 0 || sepIdx + WORKTREE_ID_SEPARATOR.length >= candidate.length) {
    return { worktreeId: null }
  }
  return { worktreeId: candidate }
}

/** False only for an id minted for another worktree; an id in no minted form names no owner. */
export function isPtySessionIdOwnedByWorktree(sessionId: string, worktreeId: string): boolean {
  const separatorIdx = sessionId.lastIndexOf(PTY_SESSION_ID_SEPARATOR)
  return separatorIdx === -1 || sessionId.slice(0, separatorIdx) === worktreeId
}

/** Bare counter ids from the in-process local provider; a start never reattaches one by id alone, only through a pane main already binds it to. */
export function isLocalCounterPtyId(sessionId: string): boolean {
  return /^\d+$/.test(sessionId)
}

const SERVE_PTY_SESSION_TAG = 'serve-'

/** Serve ids carry their workspace like daemon-minted ids so inventory never re-files them by cwd (#36716). */
export function mintServePtySessionId(worktreeId: string, uuid: string): string {
  return `${worktreeId}${PTY_SESSION_ID_SEPARATOR}${SERVE_PTY_SESSION_TAG}${uuid}`
}

/** Accepts the workspace-less `serve-<uuid>` ids that older hosts minted and still restore. */
export function isServeMintedPtySessionId(sessionId: string): boolean {
  const separatorIdx = sessionId.lastIndexOf(PTY_SESSION_ID_SEPARATOR)
  const tag =
    separatorIdx === -1
      ? sessionId
      : sessionId.slice(separatorIdx + PTY_SESSION_ID_SEPARATOR.length)
  return tag.startsWith(SERVE_PTY_SESSION_TAG)
}
