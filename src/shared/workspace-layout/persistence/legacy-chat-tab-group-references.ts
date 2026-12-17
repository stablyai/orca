import { structuredAgentSessionHostTabId } from '../../agent-session/view/structured-agent-session-host-tab-id'
import type { TabGroup } from '../tab-groups/tab-types'
import { renameTabFolderMembers } from '../tab-groups/tab-folders'
import type { LayoutTab } from '../workspace-layout-model'
import type { OrderCandidate } from './workspace-layout-load-order'

/** Map legacy `agent-session:<id>` references in stored tab groups to their saved chat tab row IDs. */
export function normalizeLegacyChatGroupReferences(
  tabs: readonly LayoutTab[],
  candidates: readonly OrderCandidate[],
  rawStoredGroups: readonly TabGroup[]
): { storedGroups: readonly TabGroup[]; candidates: readonly OrderCandidate[] } {
  if (rawStoredGroups.length === 0) {
    return { storedGroups: rawStoredGroups, candidates }
  }
  const tabIds = new Set(tabs.map((tab) => tab.id))
  const legacyTabIdMap = new Map<string, string>()
  for (const tab of tabs) {
    if (tab.kind !== 'agent-session') {
      continue
    }
    const legacyId = structuredAgentSessionHostTabId(tab.entityId)
    if (legacyId !== tab.id && !tabIds.has(legacyId)) {
      legacyTabIdMap.set(legacyId, tab.id)
    }
  }
  const hasLegacyReference =
    legacyTabIdMap.size > 0 &&
    rawStoredGroups.some(
      (group) =>
        (group.activeTabId !== null && legacyTabIdMap.has(group.activeTabId)) ||
        group.tabOrder.some((id) => legacyTabIdMap.has(id)) ||
        (group.recentTabIds?.some((id) => legacyTabIdMap.has(id)) ?? false)
    )
  if (!hasLegacyReference) {
    return { storedGroups: rawStoredGroups, candidates }
  }
  const resolveLegacy = (tabId: string): string => legacyTabIdMap.get(tabId) ?? tabId
  const legacyGroupByTabId = new Map<string, string>()
  const storedGroups = rawStoredGroups.map((group) => {
    const tabOrder = group.tabOrder.map((tabId) => {
      const mapped = resolveLegacy(tabId)
      if (mapped !== tabId && !legacyGroupByTabId.has(mapped)) {
        legacyGroupByTabId.set(mapped, group.id)
      }
      return mapped
    })
    return {
      ...group,
      activeTabId: group.activeTabId ? resolveLegacy(group.activeTabId) : null,
      tabOrder,
      ...(group.recentTabIds ? { recentTabIds: group.recentTabIds.map(resolveLegacy) } : {}),
      ...(group.folders ? { folders: renameTabFolderMembers(group.folders, resolveLegacy) } : {})
    }
  })
  const groupsById = new Map(storedGroups.map((group) => [group.id, group]))
  const normalizedCandidates = candidates.map((candidate) => {
    const legacyGroupId = legacyGroupByTabId.get(candidate.id)
    if (!legacyGroupId) {
      return candidate
    }
    const currentGroup = candidate.groupId ? groupsById.get(candidate.groupId) : undefined
    return currentGroup?.tabOrder.includes(candidate.id)
      ? candidate
      : { ...candidate, groupId: legacyGroupId }
  })
  return { storedGroups, candidates: normalizedCandidates }
}
