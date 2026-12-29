// The host that owns a viewed teammate's workspace in the owner's window: the view environment,
// which main answers in-process as one more device of that teammate (its selector is this name).
import { parseExecutionHostId, toRuntimeExecutionHostId } from '../../execution-host/execution-host'
import { parseRemoteRuntimePtyId } from '../../remote-runtime/remote-runtime-pty-id'
import { isPersonWorkspaceKey, type PersonWorkspaceKey } from './person-workspace-key'

const VIEW_OWNER_PREFIX = 'teammate-view:'
const ACTIVITY_MARK_HOST_SEED_PREFIX = 'host:'

/** The view environment's id, and its selector: its ledgers (close and focus intents) stay its own. */
export function teammateViewOwner(key: PersonWorkspaceKey): string {
  return `${VIEW_OWNER_PREFIX}${key}`
}

/** The view environment's host: where its workspace runs and saves route (to a partition never written). */
export function teammateViewHostId(key: PersonWorkspaceKey): `runtime:${string}` {
  return toRuntimeExecutionHostId(teammateViewOwner(key))
}

/** Whether an environment id names a view: no paired host, in no catalog, list or poll. */
export function isTeammateViewOwner(owner: string | null | undefined): owner is string {
  return typeof owner === 'string' && owner.startsWith(VIEW_OWNER_PREFIX)
}

/** Whether an execution host id (`runtime:teammate-view...`) names a teammate view. */
export function isTeammateViewHostId(hostId: string | null | undefined): boolean {
  const parsed = parseExecutionHostId(hostId)
  return parsed?.kind === 'runtime' && isTeammateViewOwner(parsed.environmentId)
}

/** Whether a mirrored PTY id (`remote:teammate-view...@@...`) belongs to a teammate view. */
export function isTeammateViewPtyId(ptyId: string | null | undefined): boolean {
  if (typeof ptyId !== 'string') {
    return false
  }
  const parsed = parseRemoteRuntimePtyId(ptyId)
  return isTeammateViewOwner(parsed?.environmentId)
}

/** Whether an activity-mark seed (`host:teammate-view:...`) was recorded for a teammate view. */
export function isTeammateViewActivityMarkSeed(seed: string | null | undefined): boolean {
  return (
    typeof seed === 'string' &&
    seed.startsWith(ACTIVITY_MARK_HOST_SEED_PREFIX) &&
    isTeammateViewOwner(seed.slice(ACTIVITY_MARK_HOST_SEED_PREFIX.length))
  )
}

/** The teammate workspace a view environment shows, or null for any other environment. */
export function teammateViewKeyOf(owner: string | null | undefined): PersonWorkspaceKey | null {
  const key = isTeammateViewOwner(owner) ? owner.slice(VIEW_OWNER_PREFIX.length) : null
  return isPersonWorkspaceKey(key) ? key : null
}
