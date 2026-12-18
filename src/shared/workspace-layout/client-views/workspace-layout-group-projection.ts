import { editorFileKey, editorTabFile } from '../editor-tabs/workspace-layout-editor-tab-file'
import type { PublishedWorkspaceLayout } from '../published-layout/workspace-layout-published'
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
 * the group tree collapsed around them. Every close stays, marked live while main lays its tab out again. */
export function projectLayoutGroups(
  layout: PublishedWorkspaceLayout,
  visibleGroupIds: ReadonlySet<string>
): PublishedWorkspaceLayout {
  const groups = layout.groups.filter((group) => visibleGroupIds.has(group.id))
  const tabIds = new Set(groups.flatMap((group) => group.tabIds))
  const tabs = layout.tabs.filter((tab) => tabIds.has(tab.id))
  // A tab reopened under its closed id, maybe in a group this window does not draw, is not closed;
  // its close keeps its time, so the tab's later exit is no new close.
  const live = new Set(layout.tabs.map((tab) => tab.entityId))
  const closedTerminalTabs =
    layout.closedTerminalTabs &&
    Object.fromEntries(
      Object.entries(layout.closedTerminalTabs).map(([tabId, close]) => [
        tabId,
        live.has(tabId) ? { ...close, liveInLayout: true as const } : close
      ])
    )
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
  const editorFiles = layout.editorFiles.filter((file) => files.has(file))
  const editorDrafts = pickKeys(layout.editorDrafts, new Set(editorFiles.map(editorFileKey)))
  const browserTabStates = pickKeys(layout.browserTabStates, browserIds)
  const browserPagesByWorkspace = pickKeys(layout.browserPagesByWorkspace, browserIds)
  const groupLayout = visibleGroupTree(layout.groupLayout, new Set(groups.map((group) => group.id)))
  const {
    closedTerminalTabs: _closedTerminalTabs,
    groupLayout: _groupLayout,
    editorDrafts: _editorDrafts,
    browserTabStates: _browserTabStates,
    browserPagesByWorkspace: _browserPagesByWorkspace,
    ...rest
  } = layout
  return {
    ...rest,
    ...(closedTerminalTabs ? { closedTerminalTabs } : {}),
    ...(groups.length < layout.groups.length ? { hasHiddenGroups: true as const } : {}),
    groups,
    ...(groupLayout ? { groupLayout } : {}),
    tabs,
    editorFiles,
    ...(editorDrafts ? { editorDrafts } : {}),
    browserTabs: layout.browserTabs.filter((tab) => browserIds.has(tab.id)),
    ...(browserTabStates ? { browserTabStates } : {}),
    ...(browserPagesByWorkspace ? { browserPagesByWorkspace } : {})
  }
}
