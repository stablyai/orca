// The host that owns a viewed teammate's workspace in the owner's window: the view environment,
// which main answers in-process as one more device of that teammate (its selector is this name).
import { toRuntimeExecutionHostId } from '../../execution-host/execution-host'
import { isPersonWorkspaceKey, type PersonWorkspaceKey } from './person-workspace-key'

const VIEW_OWNER_PREFIX = 'teammate-view:'

/** The view environment's id, and its selector: its ledgers (close and focus intents) stay its own. */
export function teammateViewOwner(key: PersonWorkspaceKey): string {
  return `${VIEW_OWNER_PREFIX}${key}`
}

/** The view environment's host: where its workspace runs and saves route (to a partition never written). */
export function teammateViewHostId(key: PersonWorkspaceKey): `runtime:${string}` {
  return toRuntimeExecutionHostId(teammateViewOwner(key))
}

/** Whether an environment id names a view: no paired host, in no catalog, list or poll. */
export function isTeammateViewOwner(owner: string): boolean {
  return owner.startsWith(VIEW_OWNER_PREFIX)
}

/** The teammate workspace a view environment shows, or null for any other environment. */
export function teammateViewKeyOf(owner: string | null | undefined): PersonWorkspaceKey | null {
  const key = owner?.startsWith(VIEW_OWNER_PREFIX) ? owner.slice(VIEW_OWNER_PREFIX.length) : null
  return isPersonWorkspaceKey(key) ? key : null
}
