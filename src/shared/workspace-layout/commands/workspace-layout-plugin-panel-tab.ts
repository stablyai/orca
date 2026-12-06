// A plugin panel placed in a tab: its entity is the panel's tab key, and a workspace holds one tab per panel.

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
  const drawn = drawnTabOpen(model, key, command.tabId, samePanel, true)
  if (drawn) {
    return drawn
  }
  // Why: a panel has one page per window, so opening it again answers with the tab it already has.
  const existing = model.workspaces[key]?.tabs.find(samePanel)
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
