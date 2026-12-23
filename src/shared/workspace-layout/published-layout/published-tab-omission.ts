import { pruneGroupLayout } from '../../workspace-session/workspace-session-terminal-tab-close'
import type { PublishedWorkspaceLayout } from './workspace-layout-published'

/** Drop the tab-bar entries named in `tabIds`, and any split groups they alone filled. */
export function withoutPublishedTabs(
  layout: PublishedWorkspaceLayout,
  tabIds: ReadonlySet<string>
): PublishedWorkspaceLayout {
  // A group these tabs alone filled goes too, or this desktop draws an empty pane for it.
  const groups = layout.groups.flatMap((group) => {
    const kept = group.tabIds.filter((id) => !tabIds.has(id))
    return kept.length === 0 && group.tabIds.length > 0 ? [] : [{ ...group, tabIds: kept }]
  })
  const { groupLayout, ...rest } = layout
  const tree =
    groups.length < layout.groups.length
      ? pruneGroupLayout(groupLayout, new Set(groups.map((group) => group.id)))
      : groupLayout
  return {
    ...rest,
    ...(tree ? { groupLayout: tree } : {}),
    groups,
    tabs: layout.tabs.filter((tab) => !tabIds.has(tab.id))
  }
}
