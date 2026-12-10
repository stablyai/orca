// Per-map WeakMap caches for teammate-view tab leak scanning so untouched 2,800-workspace maps hit in O(1).

import {
  isTeammateViewHostId,
  isTeammateViewPtyId
} from '../workspace/identity/teammate-view-owner-name'
import type { WorkspaceSessionState } from './workspace-session-state-types'

export const NO_TEAMMATE_TAB_IDS: ReadonlySet<string> = new Set()
const teammateTabsByWorktreeCache = new WeakMap<object, ReadonlySet<string>>()
const teammateTabsByLayoutCache = new WeakMap<object, ReadonlySet<string>>()
const teammateTabsByUnifiedHostCache = new WeakMap<object, ReadonlySet<string>>()

export function layoutHasTeammateViewPty(
  layout: { ptyIdsByLeafId?: Record<string, string> } | undefined
): boolean {
  return Boolean(
    layout?.ptyIdsByLeafId && Object.values(layout.ptyIdsByLeafId).some(isTeammateViewPtyId)
  )
}

export function markTeammateViewTabMapClean(
  kind: 'tabsByWorktree' | 'terminalLayoutsByTabId' | 'unifiedTabs',
  map: object
): void {
  if (kind === 'tabsByWorktree') {
    teammateTabsByWorktreeCache.set(map, NO_TEAMMATE_TAB_IDS)
  } else if (kind === 'terminalLayoutsByTabId') {
    teammateTabsByLayoutCache.set(map, NO_TEAMMATE_TAB_IDS)
  } else {
    teammateTabsByUnifiedHostCache.set(map, NO_TEAMMATE_TAB_IDS)
  }
}

export function cachedTabsByWorktreeLeaks(
  record: WorkspaceSessionState['tabsByWorktree'] | undefined
): ReadonlySet<string> {
  if (!record) {
    return NO_TEAMMATE_TAB_IDS
  }
  const cached = teammateTabsByWorktreeCache.get(record)
  if (cached) {
    return cached
  }
  let ids: Set<string> | null = null
  for (const tabs of Object.values(record)) {
    for (const tab of tabs) {
      if (isTeammateViewPtyId(tab.ptyId)) {
        ;(ids ??= new Set()).add(tab.id)
      }
    }
  }
  const result: ReadonlySet<string> = ids ?? NO_TEAMMATE_TAB_IDS
  teammateTabsByWorktreeCache.set(record, result)
  return result
}

export function cachedLayoutLeaks(
  record: WorkspaceSessionState['terminalLayoutsByTabId'] | undefined
): ReadonlySet<string> {
  if (!record) {
    return NO_TEAMMATE_TAB_IDS
  }
  const cached = teammateTabsByLayoutCache.get(record)
  if (cached) {
    return cached
  }
  let ids: Set<string> | null = null
  for (const [tabId, layout] of Object.entries(record)) {
    if (layoutHasTeammateViewPty(layout)) {
      ;(ids ??= new Set()).add(tabId)
    }
  }
  const result: ReadonlySet<string> = ids ?? NO_TEAMMATE_TAB_IDS
  teammateTabsByLayoutCache.set(record, result)
  return result
}

export function cachedUnifiedHostLeaks(
  record: WorkspaceSessionState['unifiedTabs'] | undefined
): ReadonlySet<string> {
  if (!record) {
    return NO_TEAMMATE_TAB_IDS
  }
  const cached = teammateTabsByUnifiedHostCache.get(record)
  if (cached) {
    return cached
  }
  let ids: Set<string> | null = null
  for (const tabs of Object.values(record)) {
    for (const tab of tabs) {
      if (isTeammateViewHostId(tab.executionHostId)) {
        ;(ids ??= new Set()).add(tab.id)
        if (tab.contentType === 'terminal') {
          ids.add(tab.entityId)
        }
      }
    }
  }
  const result: ReadonlySet<string> = ids ?? NO_TEAMMATE_TAB_IDS
  teammateTabsByUnifiedHostCache.set(record, result)
  return result
}
