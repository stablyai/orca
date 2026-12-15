// Main records the floating workspace's file-explorer tab under the window's IDs so it survives restart; the tree itself stays in the window.

import { applied, refuse, type Applied } from './workspace-layout-command-steps'
import type { CommandOf, LayoutContext } from '../workspace-layout-command-types'
import { drawnTabOpen, withSendersGroup } from './workspace-layout-content-commands'
import type { WorkspaceLayoutModel } from '../workspace-layout-model'
import { placeContentTab } from './workspace-layout-tab-commands'

export function openFileExplorerTab(
  model: WorkspaceLayoutModel,
  command: CommandOf<'openFileExplorerTab'>,
  context: LayoutContext
): Applied {
  const key = command.workspace
  const drawn = drawnTabOpen(model, key, command.tabId, (tab) => tab.kind === 'file-explorer')
  if (drawn) {
    return drawn
  }
  const workspace = model.workspaces[key]
  // Singleton by identity, not request id: a second add before the first tab reaches the
  // renderer reuses the tab main already holds instead of stacking a duplicate.
  const existing = workspace?.tabs.find((tab) => tab.kind === 'file-explorer')
  if (existing) {
    return applied(model, { tabId: existing.id })
  }
  if (
    command.groupId &&
    workspace?.groups.length &&
    !workspace.groups.some((entry) => entry.id === command.groupId)
  ) {
    return refuse('group_not_found')
  }
  const tab = {
    id: command.tabId,
    entityId: command.tabId,
    kind: 'file-explorer' as const,
    createdAt: command.createdAt ?? context.now(),
    customTitle: null,
    color: null
  }
  const target = withSendersGroup(model, key, command.groupId)
  return applied(placeContentTab(target, key, tab, command, context).model, { tabId: tab.id })
}
