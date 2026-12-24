import type { WorkspaceSessionState } from './workspace-session-state-types'

/** The desktop window's relay ids for one host partition. A baseline carries every id the window holds
 *  there; `complete` then means an owned id it leaves out has ended. A delta (after a baseline main
 *  accepted) sets and removes only the ids it names. */
export type DesktopRelayHostWrite = {
  relayIdsByTabId: Record<string, string>
  complete: boolean
  /** Present on a delta: the ids the window no longer holds. */
  removedTabIds?: string[]
}

/** For main writers that change or remove these keys' relay ids: the window no longer owns them. A
 *  main write of the same id keeps the binding, so it keeps the window's ownership. */
export function forgetDesktopRelayKeys<
  T extends Pick<WorkspaceSessionState, 'desktopRelayOwnerByTabId'>
>(session: T, tabIds: readonly string[]): T {
  const before = session.desktopRelayOwnerByTabId
  const owned = before ? tabIds.filter((tabId) => Object.hasOwn(before, tabId)) : []
  if (!before || owned.length === 0) {
    return session
  }
  const owners = { ...before }
  for (const tabId of owned) {
    delete owners[tabId]
  }
  return {
    ...session,
    desktopRelayOwnerByTabId: Object.keys(owners).length > 0 ? owners : undefined
  }
}

/** Of the keys a main writer touched, those whose relay id it changed or removed. */
export function changedRelayKeys(
  before: Record<string, string> | undefined,
  after: Record<string, string> | undefined,
  tabIds: Iterable<string>
): string[] {
  return [...new Set(tabIds)].filter((tabId) => before?.[tabId] !== after?.[tabId])
}
