// Main records window-owned emulator and hotel tabs under the window’s IDs; their content remains in the window.

import { applied, refuse, type Applied } from './workspace-layout-command-steps'
import type { CommandOf, LayoutContext } from '../workspace-layout-command-types'
import { drawnTabOpen, withSendersGroup } from './workspace-layout-content-commands'
import type { WorkspaceLayoutModel } from '../workspace-layout-model'
import { placeContentTab } from './workspace-layout-tab-commands'

export function openSimulatorTab(
  model: WorkspaceLayoutModel,
  command: CommandOf<'openSimulatorTab'>,
  context: LayoutContext
): Applied {
  return openWindowDrawnTab(model, command, context, 'simulator')
}

export function openHotelTab(
  model: WorkspaceLayoutModel,
  command: CommandOf<'openHotelTab'>,
  context: LayoutContext
): Applied {
  return openWindowDrawnTab(model, command, context, 'hotel')
}

function openWindowDrawnTab(
  model: WorkspaceLayoutModel,
  command: CommandOf<'openSimulatorTab' | 'openHotelTab'>,
  context: LayoutContext,
  kind: 'simulator' | 'hotel'
): Applied {
  const key = command.workspace
  // Only a layout-owner window sends this command, so a taken id is always refused.
  const drawn = drawnTabOpen(model, key, command.tabId, (tab) => tab.kind === kind, true)
  if (drawn) {
    return drawn
  }
  const workspace = model.workspaces[key]
  // One Hotel per workspace (hotel-tab.ts): an open that raced another gets the one already placed.
  const hotel = kind === 'hotel' ? workspace?.tabs.find((tab) => tab.kind === 'hotel') : undefined
  if (hotel) {
    return applied(model, { tabId: hotel.id })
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
    kind,
    createdAt: command.createdAt ?? context.now(),
    customTitle: null,
    color: null
  }
  const target = withSendersGroup(model, key, command.groupId)
  return applied(placeContentTab(target, key, tab, command, context).model, { tabId: tab.id })
}
