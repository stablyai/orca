import { canReplacePreviewContentType } from '../tab-groups/tab-order'
import {
  findTab,
  placeNewTab,
  refuse,
  updateTab,
  workspaceOrEmpty,
  type Applied,
  type TabPlacement
} from './workspace-layout-command-steps'
import type {
  CommandOf,
  LayoutCommandResult,
  LayoutContext
} from '../workspace-layout-command-types'
import type { LayoutContentTab, WorkspaceLayoutModel } from '../workspace-layout-model'
import { withWorkspace } from './workspace-layout-removal'
import { closeTabs } from './workspace-layout-tab-commands'

type RefusedClose = NonNullable<LayoutCommandResult['refused']>[number]

export function promotePreviewTab(
  model: WorkspaceLayoutModel,
  command: CommandOf<'promotePreviewTab'>
): Applied {
  const tab = findTab(model.workspaces[command.workspace]!, command.tabId)
  if (!tab) {
    return refuse('tab_not_found')
  }
  const promoted = { ...tab }
  delete promoted.isPreview
  return updateTab(model, command.workspace, promoted)
}

/** Place the new tab before closing its compatible preview so the group survives. Refuse the preview close normally for unsaved drafts, retaining both tabs. */
export function placeContentTab(
  model: WorkspaceLayoutModel,
  key: string,
  tab: LayoutContentTab,
  placement: TabPlacement & { dirtyTabIds?: string[] },
  context: LayoutContext
): { model: WorkspaceLayoutModel; refused: RefusedClose[] } {
  const workspace = workspaceOrEmpty(model, key)
  // A host's open names no group; a window's names one from main's own frame.
  const group =
    workspace.groups.find((entry) => entry.id === placement.groupId) ?? workspace.groups[0]
  const preview = tab.isPreview
    ? workspace.tabs.find(
        (entry) =>
          entry.isPreview &&
          (!context.visibility || context.visibility.tab(entry)) &&
          group?.tabOrder.includes(entry.id) &&
          canReplacePreviewContentType(tab.kind, entry.kind)
      )
    : undefined
  const placed = withWorkspace(
    model,
    key,
    placeNewTab(
      workspace,
      key,
      tab,
      {
        groupId: group?.id ?? placement.groupId,
        afterTabId: placement.afterTabId,
        index: placement.index
      },
      context,
      preview && !placement.dirtyTabIds?.includes(preview.id) ? preview.id : undefined
    )
  )
  if (!preview) {
    return { model: placed, refused: [] }
  }
  const closing = closeTabs(placed, {
    type: 'closeTabs',
    workspace: key,
    tabIds: [preview.id],
    dirtyTabIds: placement.dirtyTabIds
  })
  return closing.ok
    ? { model: closing.model, refused: closing.result.refused ?? [] }
    : { model: placed, refused: [] }
}
