/**
 * A saved session with some tab-bar tabs removed, and everything that named them made consistent:
 * groups lose them (a group they emptied goes, with its layout leaf), and per-workspace focus on a
 * removed tab or group moves to what is left. Terminal rows and layouts are left to the caller.
 */

import { type Tab, type TabGroup, toVisibleTabType } from '../workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from './workspace-session-state-types'
import { pruneGroupLayout } from './workspace-session-terminal-tab-close'

export function filterWorkspaceSessionTabs(
  session: WorkspaceSessionState,
  keepTab: (owner: string, tab: Tab) => boolean
): WorkspaceSessionState {
  const removedByOwner = new Map<string, Set<string>>()
  const keptTypesByOwner = new Map<string, Set<string>>()
  let unifiedTabs: Record<string, Tab[]> | undefined
  const byOwner = session.unifiedTabs ?? {}
  for (const owner of Object.keys(byOwner)) {
    const tabs = byOwner[owner]!
    let kept: Tab[] | undefined
    for (let i = 0; i < tabs.length; i++) {
      const tab = tabs[i]!
      if (i in tabs && keepTab(owner, tab)) {
        kept?.push(tab)
      } else {
        kept ??= tabs.slice(0, i)
      }
    }
    if (kept) {
      unifiedTabs ??= { ...byOwner }
      unifiedTabs[owner] = kept
      const removed = new Set<string>()
      tabs.forEach((tab) => removed.add(tab.id))
      const types = new Set<string>()
      for (const tab of kept) {
        // A kept duplicate still owns this id.
        removed.delete(tab.id)
        types.add(toVisibleTabType(tab.contentType))
      }
      removedByOwner.set(owner, removed)
      keptTypesByOwner.set(owner, types)
    }
  }
  if (!unifiedTabs) {
    return session
  }
  const tabGroups =
    session.tabGroups &&
    filterOwners(session.tabGroups, removedByOwner, (groups, owner) => {
      const removed = removedByOwner.get(owner)!
      return groups.flatMap((group) => {
        const kept = withoutTabs(group, removed)
        return kept.tabOrder.length === 0 && group.tabOrder.length > 0 ? [] : [kept]
      })
    })
  const groupIds = (owner: string): Set<string> =>
    new Set((tabGroups?.[owner] ?? []).map((group) => group.id))
  return {
    ...session,
    unifiedTabs,
    ...(tabGroups ? { tabGroups } : {}),
    ...(session.tabGroupLayouts
      ? {
          tabGroupLayouts: filterOwners(session.tabGroupLayouts, removedByOwner, (layout, owner) =>
            pruneGroupLayout(layout, groupIds(owner))
          )
        }
      : {}),
    ...(session.activeGroupIdByWorktree
      ? {
          activeGroupIdByWorktree: filterOwners(
            session.activeGroupIdByWorktree,
            removedByOwner,
            (groupId, owner) => {
              const ids = groupIds(owner)
              return ids.has(groupId) ? groupId : ids.values().next().value
            }
          )
        }
      : {}),
    ...(session.activeTabIdByWorktree
      ? {
          activeTabIdByWorktree: filterOwners(
            session.activeTabIdByWorktree,
            removedByOwner,
            (tabId, owner) => (tabId && removedByOwner.get(owner)?.has(tabId) ? undefined : tabId)
          )
        }
      : {}),
    ...(session.activeTabTypeByWorktree
      ? {
          activeTabTypeByWorktree: filterOwners(
            session.activeTabTypeByWorktree,
            removedByOwner,
            (type, owner) => (keptTypesByOwner.get(owner)?.has(type) ? type : undefined)
          )
        }
      : {})
  }
}

function withoutTabs(group: TabGroup, tabIds: ReadonlySet<string>): TabGroup {
  const tabOrder = group.tabOrder.filter((id) => !tabIds.has(id))
  const recentTabIds = group.recentTabIds?.filter((id) => !tabIds.has(id))
  const activeTabId =
    group.activeTabId && !tabIds.has(group.activeTabId)
      ? group.activeTabId
      : (recentTabIds?.at(-1) ?? tabOrder.at(-1) ?? null)
  return { ...group, tabOrder, activeTabId, ...(recentTabIds ? { recentTabIds } : {}) }
}

/** Map owners that lost tabs, dropping an owner only when mapped to no value. */
function filterOwners<T>(
  record: Record<string, T>,
  removedByOwner: ReadonlyMap<string, ReadonlySet<string>>,
  map: (value: T, owner: string) => T | null | undefined
): Record<string, T> {
  const kept: [string, T][] = []
  for (const owner of Object.keys(record)) {
    const value = record[owner]!
    if (!removedByOwner.has(owner) || value === null) {
      kept.push([owner, value])
      continue
    }
    const mapped = map(value, owner)
    if (mapped !== undefined && mapped !== null) {
      kept.push([owner, mapped])
    }
  }
  return Object.fromEntries(kept)
}
