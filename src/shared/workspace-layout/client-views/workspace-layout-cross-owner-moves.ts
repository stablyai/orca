import { leafIdsOf } from '../commands/workspace-layout-command-steps'
import type { LayoutCommand } from '../workspace-layout-command-types'
import type { WorkspaceLayout, WorkspaceLayoutModel } from '../workspace-layout-model'

/** The window that draws a group of a workspace. */
export type GroupOwnerLookup = (workspaceKey: string, groupId: string) => string

function groupOfTab(workspace: WorkspaceLayout | undefined, tabId: string): string | undefined {
  return workspace?.groups.find((group) => group.tabOrder.includes(tabId))?.id
}

function groupOfLeaf(workspace: WorkspaceLayout | undefined, leafId: string): string | undefined {
  const tab = workspace?.tabs.find(
    (entry) => entry.kind === 'terminal' && leafIdsOf(entry).includes(leafId)
  )
  return tab && groupOfTab(workspace, tab.id)
}

/** S6: whether a command moves a tab or pane between groups drawn by different windows. Such a move runs
 * inside an ownership transfer, so terminal holders move with it; an unknown source or target is left to
 * the command's own refusal. */
export function movesAcrossGroupOwners(
  model: Pick<WorkspaceLayoutModel, 'workspaces'>,
  command: LayoutCommand,
  ownerOfGroup: GroupOwnerLookup
): boolean {
  const workspace = model.workspaces[command.workspace]
  const differ = (
    fromGroupId: string | undefined,
    toWorkspaceKey: string,
    toGroupId: string | undefined
  ) =>
    fromGroupId !== undefined &&
    toGroupId !== undefined &&
    ownerOfGroup(command.workspace, fromGroupId) !== ownerOfGroup(toWorkspaceKey, toGroupId)
  if (command.type === 'moveTab') {
    return differ(groupOfTab(workspace, command.tabId), command.workspace, command.toGroupId)
  }
  if (command.type === 'moveTabs') {
    return command.moves.some((step) =>
      differ(groupOfTab(workspace, step.tabId), command.workspace, command.toGroupId)
    )
  }
  if (command.type === 'movePaneToNewTab') {
    const source = groupOfTab(workspace, command.tabId)
    return differ(source, command.workspace, command.groupId ?? source)
  }
  if (command.type === 'movePane') {
    return differ(
      groupOfTab(workspace, command.tabId),
      command.workspace,
      groupOfLeaf(workspace, command.targetLeafId)
    )
  }
  if (command.type === 'moveTabToWorkspace') {
    return command.tabs.some((tab) =>
      differ(groupOfTab(workspace, tab.tabId), command.toWorkspace, command.groupId)
    )
  }
  return false
}
