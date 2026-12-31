import type { ExecutionHostId } from '../../execution-host/execution-host'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import type { Worktree } from '../../worktree/types'
import { isActiveSidebarWorkspace, type ActiveSidebarWorkspace } from './active-workspace'

type BotSidebarRowActiveState = 'primary' | 'descendant' | 'none'

type ActiveWorkerCandidate = Pick<Worktree, 'id' | 'hostId' | 'runtimeOwnerEnvironmentId'>

/**
 * Resolves the active sidebar workspace for bot worker matching.
 * When no execution host id was recorded on the active workspace state, resolves it from
 * the active worktree record first (keeping `null` only if lookup fails) so twin worktree
 * ids across hosts do not highlight another host's bot row.
 */
export function resolveActiveSidebarWorkspace(
  worktreeId: string | null,
  executionHostId: ExecutionHostId | null | undefined,
  resolveHostId?: (worktreeId: string) => ExecutionHostId | null | undefined
): ActiveSidebarWorkspace {
  if (!worktreeId) {
    return { worktreeId: null, hostId: null }
  }
  return {
    worktreeId,
    hostId: executionHostId ?? resolveHostId?.(worktreeId) ?? null
  }
}

/** True when `line` or any descendant beneath it matches the active sidebar workspace. */
export function botWorkerLineHoldsActive(
  line: ActiveWorkerCandidate,
  childrenByParentIdentity: ReadonlyMap<string, readonly ActiveWorkerCandidate[]>,
  active: ActiveSidebarWorkspace
): boolean {
  if (!active.worktreeId) {
    return false
  }
  if (isActiveSidebarWorkspace(line, active)) {
    return true
  }
  const seen = new Set<string>([getWorktreeHostIdentity(line)])
  const queue = [...(childrenByParentIdentity.get(getWorktreeHostIdentity(line)) ?? [])]
  for (let index = 0; index < queue.length; index += 1) {
    const child = queue[index]!
    const identity = getWorktreeHostIdentity(child)
    if (seen.has(identity)) {
      continue
    }
    seen.add(identity)
    if (isActiveSidebarWorkspace(child, active)) {
      return true
    }
    queue.push(...(childrenByParentIdentity.get(identity) ?? []))
  }
  return false
}

/** The worker root under a bot that is itself active or holds the active descendant worktree. */
export function findActiveBotWorkerLine<T extends ActiveWorkerCandidate>(
  workers: readonly T[],
  childrenByParentIdentity: ReadonlyMap<string, readonly ActiveWorkerCandidate[]>,
  active: ActiveSidebarWorkspace
): T | undefined {
  if (!active.worktreeId) {
    return undefined
  }
  return workers.find((worktree) =>
    botWorkerLineHoldsActive(worktree, childrenByParentIdentity, active)
  )
}

/**
 * Resolves whether a bot's sidebar header row should paint as directly active (`primary`),
 * subtly highlighted for an active chat row or worker worktree beneath it (`descendant`), or idle (`none`).
 */
export function resolveBotSidebarRowActiveState(input: {
  isWindowMarker: boolean
  isHomeActive: boolean
  chatRowIsCurrent?: boolean
  suppressDescendant?: boolean
  hasActiveWorker: boolean
  activeWorkerIsWindowMarker?: boolean
}): BotSidebarRowActiveState {
  if (input.isWindowMarker) {
    return 'none'
  }
  if (input.isHomeActive && !input.chatRowIsCurrent) {
    return 'primary'
  }
  if (input.suppressDescendant) {
    return 'none'
  }
  if (input.chatRowIsCurrent) {
    return 'descendant'
  }
  if (input.hasActiveWorker && !input.activeWorkerIsWindowMarker) {
    return 'descendant'
  }
  return 'none'
}
