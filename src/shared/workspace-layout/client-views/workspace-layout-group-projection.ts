import type { PublishedWorkspaceLayout } from '../published-layout/workspace-layout-published'
import { visibleGroupTree } from './workspace-layout-client-visibility'

/** The part of a workspace one window draws: its groups, their tabs, those tabs' files and browser tabs. */
export function projectLayoutGroups(
  layout: PublishedWorkspaceLayout,
  visibleGroupIds: ReadonlySet<string>
): PublishedWorkspaceLayout {
  const groups = layout.groups.filter((group) => visibleGroupIds.has(group.id))
  const shown = new Set(groups.flatMap((group) => group.tabIds))
  const shownEntities = new Set<string>()
  const hiddenEntities = new Set<string>()
  for (const tab of layout.tabs) {
    ;(shown.has(tab.id) ? shownEntities : hiddenEntities).add(tab.entityId)
  }
  // A file or browser tab no tab names stays with every window, as the git-graph projection keeps it.
  const keeps = (entityId: string) => shownEntities.has(entityId) || !hiddenEntities.has(entityId)
  const { groupLayout: fullTree, ...rest } = layout
  const groupLayout = visibleGroupTree(fullTree, new Set(groups.map((group) => group.id)))
  return {
    ...rest,
    groups,
    ...(groupLayout ? { groupLayout } : {}),
    tabs: layout.tabs.filter((tab) => shown.has(tab.id)),
    editorFiles: layout.editorFiles.filter((file) => keeps(file.filePath)),
    browserTabs: layout.browserTabs.filter((tab) => keeps(tab.id))
  }
}
