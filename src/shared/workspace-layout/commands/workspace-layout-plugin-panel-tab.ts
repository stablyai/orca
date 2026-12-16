import { isPluginPanelTabKey } from '../../plugins/frames/plugin-tab-key'
import { applied, refuse, type Applied } from './workspace-layout-command-steps'
import type { CommandOf, LayoutContext } from '../workspace-layout-command-types'
import { drawnTabOpen, withSendersGroup } from './workspace-layout-content-commands'
import type { LayoutTab, WorkspaceLayoutModel } from '../workspace-layout-model'
import { placeContentTab } from './workspace-layout-tab-commands'

export function openPluginPanelTab(
  model: WorkspaceLayoutModel,
  command: CommandOf<'openPluginPanelTab'>,
  context: LayoutContext
): Applied {
  const key = command.workspace
  if (!isPluginPanelTabKey(command.panelTabKey)) {
    return refuse('invalid_params')
  }
  const samePanel = (tab: LayoutTab): boolean =>
    tab.kind === 'plugin-panel' && tab.entityId === command.panelTabKey
  const drawn = drawnTabOpen(model, key, command.tabId, samePanel)
  if (drawn) {
    return drawn
  }
  // A panel tab in another window cannot be activated by the sender.
  const existing = model.workspaces[key]?.tabs.find(
    (tab) => samePanel(tab) && context.visibility?.tab(tab) !== false
  )
  if (existing) {
    return applied(model, { tabId: existing.id })
  }
  const tab = {
    id: command.tabId ?? context.mintId(),
    entityId: command.panelTabKey,
    kind: 'plugin-panel' as const,
    createdAt: command.createdAt ?? context.now(),
    customTitle: null,
    color: null
  }
  const target = withSendersGroup(model, key, command.groupId)
  return applied(placeContentTab(target, key, tab, command, context).model, { tabId: tab.id })
}

export function canFoldPanelTabs(
  model: WorkspaceLayoutModel,
  command: CommandOf<'closeTabs'>
): boolean {
  const { panelFolds, tabIds } = command
  if (!panelFolds) {
    return true
  }
  const panels = new Map(
    (model.workspaces[command.workspace]?.tabs ?? [])
      .filter((tab) => tab.kind === 'plugin-panel')
      .map((tab) => [tab.id, tab.entityId])
  )
  const closing = new Set(tabIds)
  return (
    closing.size === tabIds.length &&
    tabIds.length === panelFolds.length &&
    panelFolds.every(
      ({ tabId, keepId, key }, index) =>
        tabIds[index] === tabId &&
        panels.get(tabId) === key &&
        panels.get(keepId) === key &&
        !closing.has(keepId)
    )
  )
}
