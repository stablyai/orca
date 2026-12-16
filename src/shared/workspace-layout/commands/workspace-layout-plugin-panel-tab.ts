import { isPluginPanelTabKey } from '../../plugins/frames/plugin-tab-key'
import { applied, refuse, type Applied } from './workspace-layout-command-steps'
import type { CommandOf, LayoutContext } from '../workspace-layout-command-types'
import {
  drawnTabOpen,
  missingSenderGroup,
  withSendersGroup
} from './workspace-layout-content-commands'
import type { LayoutTab, WorkspaceLayoutModel } from '../workspace-layout-model'
import type { PanelTransfer } from '../workspace-layout-tab-placement'
import { moveTab, openInNewGroup, splitGroup } from './workspace-layout-group-commands'
import { closeTabs, placeContentTab } from './workspace-layout-tab-commands'

export function openPluginPanelTab(
  model: WorkspaceLayoutModel,
  command: CommandOf<'openPluginPanelTab'>,
  context: LayoutContext
): Applied {
  const key = command.workspace
  if (!isPluginPanelTabKey(command.panelTabKey)) {
    return refuse('invalid_params')
  }
  // A panel tab in another window cannot be activated by the sender, even by id.
  const samePanel = (tab: LayoutTab): boolean =>
    tab.kind === 'plugin-panel' &&
    tab.entityId === command.panelTabKey &&
    context.visibility?.tab(tab) !== false
  const drawn = drawnTabOpen(model, key, command.tabId, samePanel)
  if (drawn) {
    return drawn
  }
  const existing = model.workspaces[key]?.tabs.find(samePanel)
  if (existing) {
    return applied(model, { tabId: existing.id })
  }
  return openInNewGroup(model, command, (next) => {
    if (missingSenderGroup(next.workspaces[key], command.groupId)) {
      return refuse('group_not_found')
    }
    const tab = {
      id: command.tabId ?? context.mintId(),
      entityId: command.panelTabKey,
      kind: 'plugin-panel' as const,
      createdAt: command.createdAt ?? context.now(),
      customTitle: null,
      color: null
    }
    const target = withSendersGroup(next, key, command.groupId)
    return applied(placeContentTab(target, key, tab, command, context).model, {
      tabId: tab.id,
      ...(next !== model ? { groupId: command.groupId } : {})
    })
  })
}

export function applyPanelTransfer(
  model: WorkspaceLayoutModel,
  command: CommandOf<'closeTabs'>,
  { folds, moves }: PanelTransfer,
  context: LayoutContext
): Applied {
  const { workspace, tabIds } = command
  const panels = new Map(
    (model.workspaces[command.workspace]?.tabs ?? [])
      .filter((tab) => tab.kind === 'plugin-panel')
      .map((tab) => [tab.id, tab.entityId])
  )
  const closing = new Set(tabIds)
  if (
    !folds.length ||
    closing.size !== tabIds.length ||
    tabIds.length !== folds.length ||
    folds.some(
      ({ tabId, keepId, key }, index) =>
        tabIds[index] !== tabId ||
        panels.get(tabId) !== key ||
        panels.get(keepId) !== key ||
        closing.has(keepId)
    )
  ) {
    return refuse('group_set_changed')
  }
  let next = model
  for (const move of moves) {
    let toGroupId = 'toGroupId' in move ? move.toGroupId : undefined
    for (const step of move.moves) {
      if (!toGroupId && 'besideGroupId' in move) {
        const split = splitGroup(
          next,
          {
            type: 'splitGroup',
            workspace,
            tabId: step.tabId,
            besideGroupId: move.besideGroupId,
            direction: 'right'
          },
          context
        )
        if (!split.ok || !split.result.groupId) {
          return refuse('group_set_changed')
        }
        next = split.model
        toGroupId = split.result.groupId
        continue
      }
      if (!toGroupId) {
        return refuse('group_not_found')
      }
      const moved = moveTab(next, { type: 'moveTab', workspace, toGroupId, ...step }, context)
      if (!moved.ok) {
        if (moved.code === 'tab_exists' && 'foldEditors' in move && move.foldEditors) {
          closing.add(step.tabId)
          continue
        }
        return moved
      }
      next = moved.model
    }
  }
  const result = closeTabs(next, { ...command, tabIds: [...closing] }, context)
  return result.ok && result.result.refused?.length ? refuse('group_set_changed') : result
}
