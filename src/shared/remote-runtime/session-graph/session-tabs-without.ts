// Hiding some tabs of a tab list frame from a reader while its groups, layout and active tab stay
// consistent: a group left empty goes, and the layout closes over it.
import type { TabGroupLayoutNode } from '../../workspace-layout/tab-groups/tab-types'
import type { RuntimeMobileSessionClientTab } from './runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionTabGroup,
  RuntimeMobileSessionTabsResult
} from './runtime-session-contracts'

/** Hides tabs from a client, keeping its groups, layout and active tab consistent. */
export function withoutSessionTabs(
  payload: RuntimeMobileSessionTabsResult,
  removedIds: ReadonlySet<string>
): RuntimeMobileSessionTabsResult {
  const retainedTabs = payload.tabs.filter((tab) => !removedIds.has(tab.id))
  const tabGroups = projectTabGroups(payload.tabGroups, removedIds)
  const active = selectProjectedActiveTab(
    payload.activeTabId,
    tabGroups?.find((group) => group.id === payload.activeGroupId)?.activeTabId,
    retainedTabs
  )
  const tabs = retainedTabs.map((tab) => ({ ...tab, isActive: tab.id === active?.id }))
  const groupIds = new Set(tabGroups?.map((group) => group.id) ?? [])
  const activeTopLevelId = active ? sessionTabTopLevelId(active) : null
  const activeGroupId =
    payload.activeGroupId && groupIds.has(payload.activeGroupId)
      ? payload.activeGroupId
      : (tabGroups?.find((group) =>
          activeTopLevelId ? group.tabOrder.includes(activeTopLevelId) : false
        )?.id ??
        tabGroups?.[0]?.id ??
        null)
  return {
    ...payload,
    activeGroupId,
    activeTabId: active?.id ?? null,
    activeTabType: active?.type ?? null,
    ...(tabGroups ? { tabGroups } : { tabGroups: undefined }),
    ...(payload.tabGroupLayout === undefined
      ? {}
      : { tabGroupLayout: pruneTabGroupLayout(payload.tabGroupLayout, groupIds) }),
    tabs
  }
}

/** Only the pages a desktop runs itself: no terminals, chats, groups, layout or selection. */
export function browserPagesOnlySessionTabs(
  payload: RuntimeMobileSessionTabsResult,
  isOwnPage: (tab: Extract<RuntimeMobileSessionClientTab, { type: 'browser' }>) => boolean
): RuntimeMobileSessionTabsResult {
  return {
    ...payload,
    navigationIntent: undefined,
    activeGroupId: null,
    activeTabId: null,
    activeTabType: null,
    tabGroups: undefined,
    tabGroupLayout: undefined,
    retiredTerminalSurfaces: undefined,
    closedTerminalSurfaces: undefined,
    agentSessionsUnverifiable: true,
    tabs: payload.tabs.filter((tab) => tab.type === 'browser' && isOwnPage(tab))
  }
}

function selectProjectedActiveTab(
  activeTabId: string | null,
  groupTabId: string | null | undefined,
  tabs: readonly RuntimeMobileSessionClientTab[]
): RuntimeMobileSessionClientTab | null {
  const isGroupTab = (tab: RuntimeMobileSessionClientTab): boolean =>
    sessionTabTopLevelId(tab) === groupTabId
  return (
    tabs.find((tab) => tab.id === activeTabId) ??
    tabs.find((tab) => tab.isActive) ??
    tabs.find(
      (tab) =>
        tab.type === 'terminal' && tab.leafId === tab.parentLayout?.activeLeafId && isGroupTab(tab)
    ) ??
    tabs.find(isGroupTab) ??
    tabs[0] ??
    null
  )
}

export function sessionTabTopLevelId(tab: RuntimeMobileSessionClientTab): string {
  return tab.type === 'terminal' ? tab.parentTabId : tab.id
}

function projectTabGroups(
  groups: readonly RuntimeMobileSessionTabGroup[] | undefined,
  removedIds: ReadonlySet<string>
): RuntimeMobileSessionTabGroup[] | undefined {
  const projected = groups
    ?.map((group): RuntimeMobileSessionTabGroup | null => {
      const tabOrder = group.tabOrder.filter((id) => !removedIds.has(id))
      if (tabOrder.length === 0) {
        return null
      }
      const orderedIds = new Set(tabOrder)
      const recentTabIds = group.recentTabIds?.filter((id) => orderedIds.has(id))
      return {
        ...group,
        activeTabId:
          group.activeTabId && orderedIds.has(group.activeTabId)
            ? group.activeTabId
            : (recentTabIds?.at(-1) ?? tabOrder[0] ?? null),
        tabOrder,
        ...(recentTabIds ? { recentTabIds } : {})
      }
    })
    .filter((group): group is RuntimeMobileSessionTabGroup => group !== null)
  return projected && projected.length > 0 ? projected : undefined
}

function pruneTabGroupLayout(
  layout: TabGroupLayoutNode | null | undefined,
  groupIds: ReadonlySet<string>
): TabGroupLayoutNode | null {
  if (!layout) {
    return null
  }
  if (layout.type === 'leaf') {
    return groupIds.has(layout.groupId) ? layout : null
  }
  const first = pruneTabGroupLayout(layout.first, groupIds)
  const second = pruneTabGroupLayout(layout.second, groupIds)
  if (first && second) {
    return { ...layout, first, second }
  }
  return first ?? second
}
