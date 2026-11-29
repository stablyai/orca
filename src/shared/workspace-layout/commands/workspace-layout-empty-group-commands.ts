// Empty split groups (Source Control, a chat split's chooser): main holds them in memory until their
// first tab; saves drop them, so a profile never holds one.

import {
  moveGroupLeafBesideBranch,
  removeGroupLayoutLeaf
} from '../tab-groups/tab-group-layout-tree'
import { applied, refuse, workspaceOrEmpty, type Applied } from './workspace-layout-command-steps'
import type { CommandOf, NewGroupSplit } from '../workspace-layout-command-types'
import type { WorkspaceLayout, WorkspaceLayoutModel } from '../workspace-layout-model'
import { withWorkspace } from './workspace-layout-removal'

/** The model with an empty `groupId` placed beside the split target, as the first open into it would. */
export function withNewGroup(
  model: WorkspaceLayoutModel,
  key: string,
  groupId: string,
  split: NewGroupSplit
): Applied {
  const workspaces = Object.values(model.workspaces)
  if (workspaces.some((entry) => entry.groups.some((group) => group.id === groupId))) {
    return refuse('group_exists')
  }
  const workspace = workspaceOrEmpty(model, key)
  const lastGroupId = split.besideLastGroupId ?? split.besideGroupId
  const besideHeld = [split.besideGroupId, lastGroupId].every((id) =>
    workspace.groups.some((group) => group.id === id)
  )
  // A missing split target is valid only when the window split off main’s emptied root.
  if (!besideHeld && workspace.groups.length > 0) {
    return refuse('group_not_found')
  }
  const groupLayout = besideHeld
    ? moveGroupLeafBesideBranch(
        workspace.groupLayout ?? { type: 'leaf', groupId: split.besideGroupId },
        groupId,
        split.besideGroupId,
        lastGroupId,
        split.direction
      )
    : undefined
  if (besideHeld && !groupLayout) {
    return refuse('invalid_params')
  }
  return applied(
    withWorkspace(model, key, {
      ...workspace,
      groups: [...workspace.groups, { id: groupId, tabOrder: [] }],
      ...(groupLayout ? { groupLayout } : {})
    })
  )
}

/** An empty split group (Source Control, a chat split's chooser) before its first tab; never saved. */
export function createEmptyGroup(
  model: WorkspaceLayoutModel,
  command: CommandOf<'createEmptyGroup'>
): Applied {
  if (!model.workspaces[command.workspace]?.groups.length) {
    // An empty workspace's only group is the window's root, which main never needs to hold.
    return refuse('group_not_found')
  }
  const placed = withNewGroup(model, command.workspace, command.groupId, command.split)
  return placed.ok ? applied(placed.model, { groupId: command.groupId }) : placed
}

/** Closes a group with no tab; a group that took a tab meanwhile stays. */
export function closeEmptyGroup(
  model: WorkspaceLayoutModel,
  command: CommandOf<'closeEmptyGroup'>
): Applied {
  const workspace = model.workspaces[command.workspace]!
  const group = workspace.groups.find((entry) => entry.id === command.groupId)
  if (!group || group.tabOrder.length > 0) {
    return applied(model)
  }
  const groupLayout = workspace.groupLayout
    ? (removeGroupLayoutLeaf(workspace.groupLayout, group.id) ?? undefined)
    : undefined
  const next: WorkspaceLayout = {
    ...workspace,
    groups: workspace.groups.filter((entry) => entry.id !== group.id)
  }
  if (groupLayout) {
    next.groupLayout = groupLayout
  } else {
    delete next.groupLayout
  }
  return applied(withWorkspace(model, command.workspace, next))
}
