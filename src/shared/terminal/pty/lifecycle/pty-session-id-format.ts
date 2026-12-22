/** Share minted-session parsing across main/renderer hydration and memory attribution; divergent copies caused REMOTE mislabels. */

import { parseWorkspaceKey } from '../../../workspace/identity/workspace-scope'
import { isPersonWorkspaceKey } from '../../../workspace/identity/person-workspace-key'
import { parseAppSshPtyId } from '../../../remote-runtime/ssh/ssh-pty-id'
import { isTerminalLeafId, makePaneKey } from '../../../workspace-layout/stable-pane-id'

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

const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/

/** The id with a Windows drive path spelled in forward slashes, as Windows Git lists it; WSL Git
 *  listed `C:\…` before #57602. Case and Unicode form stay exact: a case-sensitive folder can
 *  hold checkouts that differ only by case. Any other id is returned as is. */
export function windowsDriveSeparatorKey(worktreeId: string): string {
  const pathAt = worktreeId.indexOf(WORKTREE_ID_SEPARATOR) + WORKTREE_ID_SEPARATOR.length
  const path = worktreeId.slice(pathAt)
  return pathAt > WORKTREE_ID_SEPARATOR.length && WINDOWS_DRIVE_PATH.test(path)
    ? `${worktreeId.slice(0, pathAt)}${path.replace(/\\/g, '/')}`
    : worktreeId
}

/** False only for an id minted for another worktree; an id in no minted form names no owner. A
 *  terminal minted under the `C:\…` spelling of a re-keyed `C:/…` checkout is still its own. */
export function isPtySessionIdOwnedByWorktree(sessionId: string, worktreeId: string): boolean {
  const separatorIdx = sessionId.lastIndexOf(PTY_SESSION_ID_SEPARATOR)
  if (separatorIdx === -1) {
    return true
  }
  const owner = sessionId.slice(0, separatorIdx)
  return (
    owner === worktreeId || windowsDriveSeparatorKey(owner) === windowsDriveSeparatorKey(worktreeId)
  )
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

const TABLESS_PTY_SESSION_TAG = 'tabless-'

/** A terminal Orca makes no tab for by itself; the id still says so after a restart finds it running. */
export function mintTablessPtySession(
  worktreeId: string,
  uuid: string
): { sessionId: string; tabId: string; leafId: string } {
  const tabId = `${TABLESS_PTY_SESSION_TAG}${uuid}`
  return { sessionId: `${worktreeId}${PTY_SESSION_ID_SEPARATOR}${tabId}`, tabId, leafId: uuid }
}

export function isTablessTabId(tabId: string): boolean {
  return tabId.startsWith(TABLESS_PTY_SESSION_TAG)
}

/** The pane a tabless terminal is addressed by, which no layout holds until a person opens it; null
 *  for any other terminal. */
export function tablessPaneOf(
  sessionId: string
): { tabId: string; leafId: string; paneKey: string } | null {
  const separatorIdx = sessionId.lastIndexOf(PTY_SESSION_ID_SEPARATOR)
  const tabId =
    separatorIdx <= 0 ? '' : sessionId.slice(separatorIdx + PTY_SESSION_ID_SEPARATOR.length)
  const leafId = tabId.slice(TABLESS_PTY_SESSION_TAG.length)
  return isTablessTabId(tabId) && isTerminalLeafId(leafId)
    ? { tabId, leafId, paneKey: makePaneKey(tabId, leafId) }
    : null
}
