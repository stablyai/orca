import { isHiddenHostedBrowserTab } from '../../browser/client-hosting/browser-tab-visibility'
import type { WorkspaceLayout } from '../workspace-layout-model'
import type { SplitRatioIntent } from '../tab-groups/split-ratio-intents'
import type { LayoutClientVisibility } from './workspace-layout-client-visibility'

export function drawnRatioAnchorsVisible(
  workspace: WorkspaceLayout,
  ratios: readonly SplitRatioIntent[],
  visible?: LayoutClientVisibility
): boolean {
  if (!ratios.some((ratio) => ratio.drawn?.browserView)) {
    return true
  }
  const groups = new Map(workspace.groups.map((group) => [group.id, group]))
  const tabs = new Map(workspace.tabs.map((tab) => [tab.id, tab]))
  const browsers = new Map((workspace.browserTabs ?? []).map((tab) => [tab.id, tab.clientHost]))
  return ratios.every(({ drawn }) => {
    const view = drawn?.browserView
    if (!drawn || !view) {
      return true
    }
    const shown = (id: string): boolean => {
      const group = groups.get(id)
      return Boolean(
        group &&
        visible?.group?.(id) !== false &&
        (!group.tabOrder.length ||
          group.tabOrder.some((tabId) => {
            const tab = tabs.get(tabId)
            return (
              tab &&
              visible?.tab(tab) !== false &&
              (tab.kind !== 'browser' ||
                !isHiddenHostedBrowserTab(browsers.get(tab.entityId), view))
            )
          }))
      )
    }
    return shown(drawn.first) && shown(drawn.second)
  })
}
