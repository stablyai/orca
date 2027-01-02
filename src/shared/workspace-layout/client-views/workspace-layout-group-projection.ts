import { editorFileKey, editorTabFile } from '../editor-tabs/workspace-layout-editor-tab-file'
import type { PublishedWorkspaceLayout } from '../published-layout/workspace-layout-published'
import { pruneTabGroupLayout } from '../tab-groups/tab-group-moves'
import { TAB_CONTENT_TRAITS } from '../tab-groups/tab-types'
import { visibleGroupTree } from './workspace-layout-client-visibility'

function pickKeys<V>(
  record: Readonly<Record<string, V>> | undefined,
  keep: ReadonlySet<string>
): Record<string, V> | undefined {
  if (!record) {
    return undefined
  }
  const picked = Object.fromEntries(Object.entries(record).filter(([key]) => keep.has(key)))
  return Object.keys(picked).length > 0 ? picked : undefined
}

/** A window's part of a workspace: these groups, their tabs, those tabs' editor files and browser tabs, and
 * the group tree collapsed around them. */
export function projectLayoutGroups(
  layout: PublishedWorkspaceLayout,
  visibleGroupIds: ReadonlySet<string>,
  /** Off: shown groups keep the full tree's ratios. */
  equalizeSplits = true
): PublishedWorkspaceLayout {
  const groups = layout.groups.filter((group) => visibleGroupIds.has(group.id))
  const tabIds = new Set(groups.flatMap((group) => group.tabIds))
  const tabs = layout.tabs.filter((tab) => tabIds.has(tab.id))
  const files = new Set(
    tabs.flatMap((tab) => {
      const file =
        Object.hasOwn(TAB_CONTENT_TRAITS, tab.kind) &&
        TAB_CONTENT_TRAITS[tab.kind].visibleType === 'editor'
          ? editorTabFile(layout, tab.entityId)
          : undefined
      return file ? [file] : []
    })
  )
  const browserIds = new Set(tabs.flatMap((tab) => (tab.kind === 'browser' ? [tab.entityId] : [])))
  const browserTabs = layout.browserTabs.filter((tab) => browserIds.has(tab.id))
  const browserPageIds = new Set(
    browserTabs.flatMap((tab) => (tab.pageIds?.length ? tab.pageIds : [tab.id]))
  )
  const editorFiles = layout.editorFiles.filter((file) => files.has(file))
  const editorDrafts = pickKeys(layout.editorDrafts, new Set(editorFiles.map(editorFileKey)))
  const browserTabStates = pickKeys(layout.browserTabStates, browserIds)
  const browserPagesByWorkspace = pickKeys(layout.browserPagesByWorkspace, browserIds)
  const browserAnnotationsByPageId = pickKeys(layout.browserAnnotationsByPageId, browserPageIds)
  const shownIds = new Set(groups.map((group) => group.id))
  const groupLayout = equalizeSplits
    ? visibleGroupTree(layout.groupLayout, shownIds)
    : pruneTabGroupLayout(layout.groupLayout, shownIds)
  const {
    groupLayout: _groupLayout,
    editorDrafts: _editorDrafts,
    browserTabStates: _browserTabStates,
    browserPagesByWorkspace: _browserPagesByWorkspace,
    browserAnnotationsByPageId: _browserAnnotationsByPageId,
    ...rest
  } = layout
  return {
    ...rest,
    groups,
    ...(groupLayout ? { groupLayout } : {}),
    tabs,
    editorFiles,
    ...(editorDrafts ? { editorDrafts } : {}),
    browserTabs,
    ...(browserTabStates ? { browserTabStates } : {}),
    ...(browserPagesByWorkspace ? { browserPagesByWorkspace } : {}),
    ...(browserAnnotationsByPageId ? { browserAnnotationsByPageId } : {})
  }
}
