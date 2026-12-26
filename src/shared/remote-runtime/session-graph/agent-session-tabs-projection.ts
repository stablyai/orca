import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from './runtime-session-contracts'

type AgentSessionTabsProjectionFields<TTab extends { type: string; id: string }> = {
  activeGroupId: string | null
  activeTabId: string | null
  activeTabType: RuntimeMobileSessionTabsResult['activeTabType']
  tabGroups?: RuntimeMobileSessionTabsResult['tabGroups']
  tabs: TTab[]
}

/** Narrow tab and group fields to structured agent-session tabs without copying envelope fields. */
export function projectAgentSessionTabsFields<TTab extends { type: string; id: string }>(
  snapshot: Pick<
    RuntimeMobileSessionTabsResult | RuntimeMobileSessionTabsSnapshot,
    'activeGroupId' | 'activeTabId' | 'activeTabType' | 'tabGroups'
  > & { tabs: readonly TTab[] }
): AgentSessionTabsProjectionFields<TTab> {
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
  return {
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

/** Narrow a host inventory snapshot to its structured agent-session tabs and pruned group order. */
export function projectAgentSessionTabsSnapshot(
  snapshot: RuntimeMobileSessionTabsResult
): RuntimeMobileSessionTabsResult {
  const { tabGroupLayout: _layout, tabGroups: _tabGroups, ...rest } = snapshot
  return {
    ...rest,
    ...projectAgentSessionTabsFields(snapshot)
  }
}
