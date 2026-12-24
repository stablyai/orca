import type { LayoutCommand } from '../workspace-layout-command-types'
import type { WorkspaceLayout, WorkspaceLayoutModel } from '../workspace-layout-model'

/** The window that draws a group of a workspace. */
export type GroupOwnerLookup = (workspaceKey: string, groupId: string) => string

export function groupOfTab(
  workspace: WorkspaceLayout | undefined,
  tabId: string
): string | undefined {
  return workspace?.groups.find((group) => group.tabOrder.includes(tabId))?.id
}

/** S6: whether a command moves a tab between groups drawn by different windows (a split moves its tab
 * into a new group beside the anchor, which S7 gives the anchor's window). Such a move runs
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
  if (command.type === 'movePaneToTab') {
    return differ(
      groupOfTab(workspace, command.tabId),
      command.workspace,
      groupOfTab(workspace, command.targetTabId)
    )
  }
  if (command.type === 'movePaneToNewTab') {
    const source = groupOfTab(workspace, command.tabId)
    return differ(source, command.workspace, command.groupId ?? source)
  }
  if (command.type === 'splitGroup') {
    return differ(groupOfTab(workspace, command.tabId), command.workspace, command.besideGroupId)
  }
  if (command.type === 'moveTabToWorkspace') {
    return command.tabs.some((tab) =>
      differ(groupOfTab(workspace, tab.tabId), command.toWorkspace, command.groupId)
    )
  }
  return false
}
