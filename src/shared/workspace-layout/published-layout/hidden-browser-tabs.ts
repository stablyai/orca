import { pruneGroupLayout } from '../../workspace-session/workspace-session-terminal-tab-close'
import { withShownTabIds } from '../tab-groups/tab-folders'
import type { PublishedWorkspaceLayout } from './workspace-layout-published'

function omitHiddenRecord<T>(
  record: Record<string, T> | undefined,
  hidden: ReadonlySet<string>
): Record<string, T> | undefined {
  if (!record) {
    return undefined
  }
  let changed = false
  const kept: Record<string, T> = {}
  for (const [id, value] of Object.entries(record)) {
    if (hidden.has(id)) {
      changed = true
    } else {
      kept[id] = value
    }
  }
  if (!changed) {
    return record
  }
  return Object.keys(kept).length > 0 ? kept : undefined
}

/** Drop browser tab records named in `hidden`, their tab-bar entries, and any split groups they alone filled. */
export function withoutHiddenBrowserTabs(
  layout: PublishedWorkspaceLayout,
  hidden: ReadonlySet<string>
): PublishedWorkspaceLayout {
  if (hidden.size === 0) {
    return layout
  }
  const tabIds = new Set(
    layout.tabs.flatMap((tab) =>
      tab.kind === 'browser' && hidden.has(tab.entityId) ? [tab.id] : []
    )
  )
  // A group these tabs alone filled goes too, or this desktop draws an empty pane for it.
  const groups = layout.groups.flatMap((group) => {
    const kept = group.tabIds.filter((id) => !tabIds.has(id))
    return kept.length === 0 && group.tabIds.length > 0 ? [] : [withShownTabIds(group, kept)]
  })
  const { groupLayout, browserTabStates, browserPagesByWorkspace, ...rest } = layout
  const tree =
    groups.length < layout.groups.length
      ? pruneGroupLayout(groupLayout, new Set(groups.map((group) => group.id)))
      : groupLayout
  const keptStates = omitHiddenRecord(browserTabStates, hidden)
  const keptPages = omitHiddenRecord(browserPagesByWorkspace, hidden)
  return {
    ...rest,
    ...(tree ? { groupLayout: tree } : {}),
    groups,
    tabs: layout.tabs.filter((tab) => !tabIds.has(tab.id)),
    browserTabs: layout.browserTabs.filter((tab) => !hidden.has(tab.id)),
    ...(keptStates ? { browserTabStates: keptStates } : {}),
    ...(keptPages ? { browserPagesByWorkspace: keptPages } : {})
  }
}
