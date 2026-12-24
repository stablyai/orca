import {
  normalizeTabFolders,
  setTabFolderMembers,
  tabFolderName,
  tabFolderOf
} from '../tab-groups/tab-folders'
import type { TabFolder, TabFolderTarget } from '../tab-groups/tab-types'
import type { CommandOf, LayoutCommand, LayoutContext } from '../workspace-layout-command-types'
import type { LayoutGroup, WorkspaceLayout, WorkspaceLayoutModel } from '../workspace-layout-model'
import { applied, refuse, type Applied } from './workspace-layout-command-steps'
import { withWorkspace } from './workspace-layout-removal'

function withGroup(
  model: WorkspaceLayoutModel,
  key: string,
  workspace: WorkspaceLayout,
  group: LayoutGroup
): WorkspaceLayoutModel {
  return withWorkspace(model, key, {
    ...workspace,
    groups: workspace.groups.map((entry) => (entry.id === group.id ? group : entry))
  })
}

/** Tabs no folder takes: pinned ones, and a bot's Home, which keeps a fixed slot before the strip. */
function folderlessTabIds(
  workspace: WorkspaceLayout,
  key: string,
  context: Pick<LayoutContext, 'leadChatOf'>
): ReadonlySet<string> {
  const leadChat = context.leadChatOf?.(key)
  return new Set(
    workspace.tabs.flatMap((tab) =>
      tab.isPinned || (leadChat && tab.kind === 'agent-session' && tab.entityId === leadChat)
        ? [tab.id]
        : []
    )
  )
}

/** Joining tabs go after the folder's last other member; a new folder's after its first tab. */
function placeJoiningTabs(
  tabOrder: readonly string[],
  tabIds: readonly string[],
  others: readonly string[]
): string[] {
  const anchors = new Set(others.length > 0 ? others : tabIds.slice(0, 1))
  const moving = others.length > 0 ? tabIds : tabIds.slice(1)
  const movingIds = new Set(moving)
  const order = tabOrder.filter((id) => !movingIds.has(id))
  let at = 0
  order.forEach((id, index) => {
    if (anchors.has(id)) {
      at = index + 1
    }
  })
  order.splice(at, 0, ...moving)
  return order
}

export function setTabFolder(
  model: WorkspaceLayoutModel,
  command: CommandOf<'setTabFolder'>,
  context: LayoutContext
): Applied {
  const workspace = model.workspaces[command.workspace]!
  const { tabIds } = command
  if (tabIds.length === 0 || new Set(tabIds).size !== tabIds.length) {
    return refuse('invalid_params')
  }
  const group = workspace.groups.find((entry) => entry.tabOrder.includes(tabIds[0]!))
  if (!group) {
    return refuse('tab_not_found')
  }
  // A folder lives in one group.
  if (tabIds.some((tabId) => !group.tabOrder.includes(tabId))) {
    return refuse('invalid_params')
  }
  const folderless = folderlessTabIds(workspace, command.workspace, context)
  if (tabIds.some((tabId) => folderless.has(tabId))) {
    return refuse('tab_pinned')
  }
  if (command.folder === null) {
    if (!tabIds.some((tabId) => tabFolderOf(group, tabId))) {
      return applied(model, { groupId: group.id })
    }
    const next = setTabFolderMembers(group, tabIds, null)
    return applied(withGroup(model, command.workspace, workspace, next), { groupId: group.id })
  }
  const target = command.folder
  let folder: TabFolder | undefined
  if ('id' in target) {
    folder = group.folders?.find((entry) => entry.id === target.id)
    if (!folder) {
      const name = target.name === undefined ? null : tabFolderName(target.name)
      const idTaken = workspace.groups.some((entry) =>
        entry.folders?.some((existing) => existing.id === target.id)
      )
      if (!name || idTaken) {
        return refuse('invalid_params')
      }
      folder = { id: target.id, name, tabIds: [] }
    }
  } else {
    const name = tabFolderName(target.name)
    if (!name) {
      return refuse('invalid_params')
    }
    folder = group.folders?.find((entry) => entry.name === name) ?? {
      id: context.mintId(),
      name,
      tabIds: []
    }
  }
  const into = folder
  // Members stay where they are, so a repeated request changes nothing.
  const joining = tabIds.filter((tabId) => !into.tabIds.includes(tabId))
  if (joining.length === 0) {
    return applied(model, { groupId: group.id })
  }
  const withFolder: LayoutGroup = {
    ...group,
    tabOrder: placeJoiningTabs(group.tabOrder, joining, into.tabIds),
    folders: group.folders?.includes(into) ? group.folders : [...(group.folders ?? []), into]
  }
  const next = normalizeTabFolders(setTabFolderMembers(withFolder, joining, into.id), (tabId) =>
    folderless.has(tabId)
  )
  return applied(withGroup(model, command.workspace, workspace, next), { groupId: group.id })
}

export function updateTabFolder(
  model: WorkspaceLayoutModel,
  command: CommandOf<'updateTabFolder'>
): Applied {
  const workspace = model.workspaces[command.workspace]!
  const group = workspace.groups.find((entry) => entry.id === command.groupId)
  if (!group) {
    return refuse('group_not_found')
  }
  const folder = group.folders?.find((entry) => entry.id === command.folderId)
  if (!folder) {
    return refuse('invalid_params')
  }
  const name = command.name === undefined ? folder.name : tabFolderName(command.name)
  if (!name) {
    return refuse('invalid_params')
  }
  // An empty color is no color: the folder goes back to the one picked by id.
  const color = command.color === undefined ? folder.color : command.color || undefined
  const collapsed = command.collapsed ?? folder.collapsed ?? false
  if (name === folder.name && color === folder.color && collapsed === (folder.collapsed ?? false)) {
    return applied(model, { groupId: group.id })
  }
  const updated: TabFolder = {
    id: folder.id,
    name,
    ...(color === undefined ? {} : { color }),
    ...(collapsed ? { collapsed } : {}),
    tabIds: folder.tabIds
  }
  const next: LayoutGroup = {
    ...group,
    folders: group.folders!.map((entry) => (entry === folder ? updated : entry))
  }
  return applied(withGroup(model, command.workspace, workspace, next), { groupId: group.id })
}

/** A tab the open command added joins its `tabFolder` in the same write; the open applies either
 *  way, and an id or anchor the new tab's group does not hold joins nothing. A pane moved out to a
 *  new tab came from its tab, so it joins that tab's folder. */
export function withOpenedTabInFolder(
  previous: WorkspaceLayoutModel,
  command: LayoutCommand,
  result: Applied,
  context: LayoutContext
): Applied {
  const target =
    'tabFolder' in command
      ? command.tabFolder
      : command.type === 'movePaneToNewTab'
        ? { withTabId: command.tabId }
        : undefined
  const tabId = result.ok ? result.result.tabId : undefined
  if (!result.ok || !target || !tabId) {
    return result
  }
  const workspace = result.model.workspaces[command.workspace]
  const group = workspace?.groups.find((entry) => entry.tabOrder.includes(tabId))
  if (!group || previous.workspaces[command.workspace]?.tabs.some((tab) => tab.id === tabId)) {
    return result
  }
  const existing =
    'name' in target
      ? undefined
      : group.folders?.find((entry) =>
          'id' in target ? entry.id === target.id : entry.tabIds.includes(target.withTabId)
        )
  const folder: TabFolderTarget | undefined =
    'name' in target ? { name: target.name } : existing && { id: existing.id }
  if (!folder) {
    return result
  }
  const joined = setTabFolder(
    result.model,
    { type: 'setTabFolder', workspace: command.workspace, tabIds: [tabId], folder },
    context
  )
  return joined.ok ? { ...result, model: joined.model } : result
}

/** Restores folder rules in every workspace a command changed; unchanged workspaces stay as they are. */
export function withNormalizedTabFolders(
  previous: WorkspaceLayoutModel,
  next: WorkspaceLayoutModel,
  context: Pick<LayoutContext, 'leadChatOf'>
): WorkspaceLayoutModel {
  let model = next
  for (const [key, workspace] of Object.entries(next.workspaces)) {
    if (
      previous.workspaces[key] === workspace ||
      !workspace.groups.some((group) => group.folders)
    ) {
      continue
    }
    const folderless = folderlessTabIds(workspace, key, context)
    const groups = workspace.groups.map((group) =>
      normalizeTabFolders(group, (tabId) => folderless.has(tabId))
    )
    if (groups.some((group, index) => group !== workspace.groups[index])) {
      model = withWorkspace(model, key, { ...workspace, groups })
    }
  }
  return model
}
