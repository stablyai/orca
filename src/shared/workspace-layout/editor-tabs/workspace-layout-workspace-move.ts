// The window resolves a restored editor tab’s sibling workspace owner; main moves it within the same partition.

import { splitGroup } from '../commands/workspace-layout-group-commands'
import {
  applied,
  findTab,
  placeNewTab,
  refuse,
  workspaceOrEmpty,
  type Applied
} from '../commands/workspace-layout-command-steps'
import { pinnedRunEnd } from '../tab-groups/tab-order'
import type { CommandOf, LayoutContext } from '../workspace-layout-command-types'
import { EDITOR_KINDS } from './workspace-layout-group-files'
import { sameEditorFile } from './workspace-layout-editor-tab-file'
import type { LayoutTab, WorkspaceLayout, WorkspaceLayoutModel } from '../workspace-layout-model'
import { removeTabFromWorkspace, withWorkspace } from '../commands/workspace-layout-removal'
import { withoutKey } from '../persistence/stored-record-fields'
import { workspaceRootGroupId } from '../persistence/workspace-layout-minted-ids'
import {
  movesWholeTab,
  moveWholeTab,
  tabsById,
  WHOLE_TAB_KINDS
} from '../commands/workspace-layout-whole-tab-move'

type Move = CommandOf<'moveTabToWorkspace'>['tabs'][number] & { tab: LayoutTab }

function shownFiles(workspace: WorkspaceLayout, groupId: string): Map<string, string> {
  const shown = new Map<string, string>()
  for (const id of workspace.groups.find((group) => group.id === groupId)?.tabOrder ?? []) {
    const tab = findTab(workspace, id)
    if (tab && EDITOR_KINDS.has(tab.kind)) {
      shown.set(`${tab.kind}\0${tab.entityId}`, tab.id)
    }
  }
  return shown
}

/** Move editor tabs and file records under new IDs, using the sender’s view when supplied. Fold files already shown by the destination, including earlier moves in this command. */
export function moveTabToWorkspace(
  model: WorkspaceLayoutModel,
  command: CommandOf<'moveTabToWorkspace'>,
  context: LayoutContext
): Applied {
  const { workspace: fromKey, toWorkspace: toKey } = command
  const first = model.workspaces[fromKey]?.tabs.find((tab) => tab.id === command.tabs[0]?.tabId)
  if (first && WHOLE_TAB_KINDS.has(first.kind) && movesWholeTab(command)) {
    return moveWholeTab(model, command, context)
  }
  const groupId =
    command.groupId ?? model.workspaces[toKey]?.groups[0]?.id ?? workspaceRootGroupId(toKey)
  const distinct = (ids: string[]) => new Set(ids).size === ids.length
  if (
    fromKey === toKey ||
    command.tabs.length === 0 ||
    !distinct(command.tabs.map((move) => move.tabId)) ||
    !distinct(command.tabs.map((move) => move.newTabId))
  ) {
    return refuse('invalid_params')
  }
  const sourceLayout = model.workspaces[fromKey]
  if (!sourceLayout) {
    return refuse('workspace_not_found')
  }
  let source = sourceLayout
  let target = workspaceOrEmpty(model, toKey)
  const shown = shownFiles(target, groupId)
  const moves: Move[] = []
  const folds: LayoutTab[] = []
  // Where the last tab named lands: under its new id, or as the tab it folded into.
  let landed = groupId
  for (const move of command.tabs) {
    const tab = findTab(source, move.tabId)
    if (!tab) {
      return refuse('tab_not_found')
    }
    if (!EDITOR_KINDS.has(tab.kind)) {
      return refuse('invalid_params')
    }
    const key = `${tab.kind}\0${move.newEntityId}`
    const kept = shown.get(key)
    if (kept !== undefined) {
      folds.push(tab)
      landed = kept
      continue
    }
    const held = Object.values(model.workspaces).some((workspace) =>
      workspace.tabs.some((entry) => entry.id === move.newTabId && entry !== tab)
    )
    if (held) {
      return refuse('tab_exists')
    }

    shown.set(key, move.newTabId)

    moves.push({ tab, ...move })
    landed = move.newTabId
  }
  if (!target.groups.some((group) => group.id === groupId)) {
    if (target.groups.length > 0) {
      return refuse('group_not_found')
    }
    // A workspace with no group takes the window's, as openEditorTab does.
    target = { ...target, groups: [{ id: groupId, tabOrder: [] }] }
  }
  for (const tab of folds) {
    source = withoutTab(source, tab.id)
  }
  let after = command.afterTabId
  const { visibility } = context
  for (const { tab, newTabId, newEntityId, view: newView } of moves) {
    const view = newView ?? source.editorViews?.[tab.id]
    source = withoutTab(source, tab.id)
    const order = target.groups.find((group) => group.id === groupId)?.tabOrder ?? []
    // An index counts only the tabs the sender sees.
    const seen = new Set(target.tabs.filter(visibility?.tab ?? (() => true)).map(({ id }) => id))
    target = placeNewTab(
      target,
      toKey,
      { ...tab, id: newTabId, entityId: newEntityId },
      {
        groupId,
        ...(after === undefined
          ? { index: order.length }
          : after === null
            ? {
                index: tab.isPinned
                  ? 0
                  : pinnedRunEnd(
                      order.filter((id) => seen.has(id)),
                      tabsById(target)
                    )
              }
            : { afterTabId: after })
      },
      context
    )
    after = after === undefined ? undefined : newTabId
    if (view) {
      target = { ...target, editorViews: { ...target.editorViews, [newTabId]: view } }
    }
  }
  if (command.file) {
    ;({ source, target } = moveEditorFile(source, target, command.file))
  }
  const next = withWorkspace(withWorkspace(model, fromKey, source), toKey, target)
  if (!command.splitSide || moves.length === 0) {
    return applied(next, { tabId: landed, groupId })
  }
  const split = splitGroup(
    next,
    {
      type: 'splitGroup',
      workspace: toKey,
      tabId: landed,
      besideGroupId: groupId,
      direction: command.splitSide
    },
    context
  )
  // Its group held nothing else, so there is nothing to split it from.
  return split.ok
    ? applied(split.model, { tabId: landed, groupId: split.result.groupId ?? groupId })
    : applied(next, { tabId: landed, groupId })
}

function withoutTab(workspace: WorkspaceLayout, tabId: string): WorkspaceLayout {
  const removed = removeTabFromWorkspace(workspace, tabId)
  return removed.editorViews
    ? { ...removed, editorViews: withoutKey(removed.editorViews, tabId) }
    : removed
}

function moveEditorFile(
  source: WorkspaceLayout,
  target: WorkspaceLayout,
  file: NonNullable<CommandOf<'moveTabToWorkspace'>['file']>
): { source: WorkspaceLayout; target: WorkspaceLayout } {
  const others = (files: WorkspaceLayout['editorFiles']) =>
    files?.filter((entry) => !sameEditorFile(entry, file))
  const sourceFiles = others(source.editorFiles)
  return {
    source: sourceFiles ? { ...source, editorFiles: sourceFiles } : source,
    target: { ...target, editorFiles: [...(others(target.editorFiles) ?? []), file] }
  }
}
