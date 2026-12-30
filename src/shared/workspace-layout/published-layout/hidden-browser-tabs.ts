import { withoutPublishedTabs } from './published-tab-omission'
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
  const hiddenPageIds = new Set(
    layout.browserTabs.flatMap((tab) =>
      hidden.has(tab.id) ? (tab.pageIds?.length ? tab.pageIds : [tab.id]) : []
    )
  )
  const { browserTabStates, browserPagesByWorkspace, browserAnnotationsByPageId, ...rest } =
    withoutPublishedTabs(layout, tabIds)
  const keptStates = omitHiddenRecord(browserTabStates, hidden)
  const keptPages = omitHiddenRecord(browserPagesByWorkspace, hidden)
  const keptAnnotations = omitHiddenRecord(browserAnnotationsByPageId, hiddenPageIds)
  return {
    ...rest,
    browserTabs: layout.browserTabs.filter((tab) => !hidden.has(tab.id)),
    ...(keptStates ? { browserTabStates: keptStates } : {}),
    ...(keptPages ? { browserPagesByWorkspace: keptPages } : {}),
    ...(keptAnnotations ? { browserAnnotationsByPageId: keptAnnotations } : {})
  }
}
