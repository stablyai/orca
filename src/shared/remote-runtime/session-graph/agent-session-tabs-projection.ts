import type { RuntimeMobileSessionTabsResult } from './runtime-session-contracts'

/** Narrow a host inventory snapshot to its structured agent-session tabs and pruned group order. */
export function projectAgentSessionTabsSnapshot(
  snapshot: RuntimeMobileSessionTabsResult
): RuntimeMobileSessionTabsResult {
  const tabs = snapshot.tabs.filter((tab) => tab.type === 'agent-session')
  const visibleIds = new Set(tabs.map((tab) => tab.id))
  const projectedTabGroups = snapshot.tabGroups
    ?.map((group) => ({
      ...group,
      tabOrder: group.tabOrder.filter((id) => visibleIds.has(id)),
      activeTabId:
        group.activeTabId && visibleIds.has(group.activeTabId) ? group.activeTabId : null,
      recentTabIds: group.recentTabIds?.filter((id) => visibleIds.has(id))
    }))
    .filter((group) => group.tabOrder.length > 0)
  const { tabGroupLayout: _layout, tabGroups: _tabGroups, ...rest } = snapshot
  return {
    ...rest,
    activeTabId: visibleIds.has(snapshot.activeTabId ?? '') ? snapshot.activeTabId : null,
    activeTabType:
      snapshot.activeTabId && visibleIds.has(snapshot.activeTabId) ? snapshot.activeTabType : null,
    activeGroupId:
      snapshot.activeGroupId &&
      projectedTabGroups?.some((group) => group.id === snapshot.activeGroupId)
        ? snapshot.activeGroupId
        : (projectedTabGroups?.[0]?.id ?? null),
    tabs,
    ...(projectedTabGroups !== undefined ? { tabGroups: projectedTabGroups } : {})
  }
}
