// The owner's own paired device viewing a teammate's workspace of an agent hosted on one of its paired
// servers: the view's environment (`teammateViewOwner`) is that server, reached over a connection of
// its own whose auth names the view (teammate-view-auth.ts). The window says which server hosts the
// agent as it opens the view; nothing is saved.
import {
  isPersonWorkspaceKey,
  parsePersonWorkspaceKey
} from '../../workspace/identity/person-workspace-key'
import {
  isTeammateViewOwner,
  teammateViewKeyOf,
  teammateViewOwner
} from '../../workspace/identity/teammate-view-owner-name'
import type { TeammateViewAuth } from './teammate-view-auth'

const hostOfView = new Map<string, string>()

/** Names the paired server that hosts the agent of `view`, as the window opens it; ignores anything
 *  else (it comes over IPC). */
export function bindPairedTeammateView(view: unknown, environmentId: unknown): void {
  if (
    typeof view === 'string' &&
    isPersonWorkspaceKey(view) &&
    typeof environmentId === 'string' &&
    environmentId.length > 0 &&
    !isTeammateViewOwner(environmentId)
  ) {
    hostOfView.set(teammateViewOwner(view), environmentId)
  }
}

/** Clears all in-memory teammate-view bindings (e.g. when team sharing turns off). */
export function clearPairedTeammateViews(): void {
  hostOfView.clear()
}

/** The paired server a view environment reaches, or null for any other environment. */
export function pairedTeammateViewHost(environmentId: string): string | null {
  return hostOfView.get(environmentId) ?? null
}

/** Every environment holding connections to a paired server: its own and those of views on it. */
export function environmentsReaching(environmentId: string): Set<string> {
  const views = [...hostOfView].filter(([, host]) => host === environmentId).map(([view]) => view)
  return new Set([environmentId, ...views])
}

/** What a paired server's connection for a view environment names in its auth; null for any other. */
export function pairedTeammateViewAuth(environmentId: string | undefined): TeammateViewAuth | null {
  if (environmentId === undefined || !hostOfView.has(environmentId)) {
    return null
  }
  const key = teammateViewKeyOf(environmentId)
  const ref = key ? parsePersonWorkspaceKey(key) : null
  return ref ? { accountId: ref.accountId, botId: ref.botId } : null
}
