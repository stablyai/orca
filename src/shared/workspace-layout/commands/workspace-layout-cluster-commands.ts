import { canonicalTabGap } from '../client-views/workspace-layout-client-visibility'
import {
  isTabClusterColor,
  normalizeTabClusterName,
  type TabCluster
} from '../tab-groups/tab-cluster'
import {
  normalizeTabClustersInWorkspace,
  orderTabIntoClusterRun,
  tabClusterMemberIds
} from '../tab-groups/tab-cluster-runs'
import type { CommandOf, LayoutContext } from '../workspace-layout-command-types'
import type { LayoutTab, WorkspaceLayout, WorkspaceLayoutModel } from '../workspace-layout-model'
import { applied, findTab, refuse, type Applied } from './workspace-layout-command-steps'
import { withWorkspace } from './workspace-layout-removal'

function groupOfTab(workspace: WorkspaceLayout, tabId: string) {
  return workspace.groups.find((group) => group.tabOrder.includes(tabId))
}

function withCluster(tab: LayoutTab, cluster: TabCluster | null): LayoutTab {
  if (cluster === null) {
    if (tab.cluster === undefined) {
      return tab
    }
    const next = { ...tab }
    delete next.cluster
    return next
  }
  return { ...tab, cluster }
}

export function setTabCluster(
  model: WorkspaceLayoutModel,
  command: CommandOf<'setTabCluster'>
): Applied {
  const workspace = model.workspaces[command.workspace]!
  const tab = findTab(workspace, command.tabId)
  if (!tab) {
    return refuse('tab_not_found')
  }
  if (command.cluster && tab.isPinned) {
    return refuse('invalid_params')
  }
  const group = groupOfTab(workspace, tab.id)
  if (!group) {
    return refuse('group_not_found')
  }
  let cluster = command.cluster
  let joiningMembers: string[] = []
  if (cluster) {
    joiningMembers = tabClusterMemberIds(group.tabOrder, workspace.tabs, cluster.id).filter(
      (tabId) => tabId !== tab.id
    )
    const existing = joiningMembers
      .map((tabId) => findTab(workspace, tabId)?.cluster)
      .find((candidate) => candidate !== undefined)
    if (existing) {
      cluster = existing
    } else {
      const name = normalizeTabClusterName(cluster.name)
      if (name === null || !isTabClusterColor(cluster.color)) {
        return refuse('invalid_params')
      }
      cluster = { ...cluster, name }
    }
  }
  const tabs = workspace.tabs.map((entry) =>
    entry.id === tab.id ? withCluster(entry, cluster) : entry
  )
  // Joining an existing cluster moves the tab into its run; a new cluster keeps the tab in place.
  const groups =
    cluster && joiningMembers.length > 0
      ? workspace.groups.map((entry) =>
          entry.id === group.id
            ? {
                ...entry,
                tabOrder: orderTabIntoClusterRun(entry.tabOrder, tabs, tab.id, cluster.id)
              }
            : entry
        )
      : workspace.groups
  return applied(
    withWorkspace(
      model,
      command.workspace,
      normalizeTabClustersInWorkspace({ ...workspace, tabs, groups })
    )
  )
}

export function updateTabCluster(
  model: WorkspaceLayoutModel,
  command: CommandOf<'updateTabCluster'>
): Applied {
  const workspace = model.workspaces[command.workspace]!
  const group = workspace.groups.find((entry) => entry.id === command.groupId)
  if (!group) {
    return refuse('group_not_found')
  }
  const memberIds = tabClusterMemberIds(group.tabOrder, workspace.tabs, command.clusterId)
  if (memberIds.length === 0) {
    return refuse('invalid_params')
  }
  if (command.name !== undefined && normalizeTabClusterName(command.name) === null) {
    return refuse('invalid_params')
  }
  if (command.color !== undefined && !isTabClusterColor(command.color)) {
    return refuse('invalid_params')
  }
  const members = new Set(memberIds)
  const tabs = workspace.tabs.map((tab) => {
    if (!members.has(tab.id) || !tab.cluster) {
      return tab
    }
    const next: TabCluster = { ...tab.cluster }
    if (command.name !== undefined) {
      next.name = normalizeTabClusterName(command.name)!
    }
    if (command.color !== undefined) {
      next.color = command.color
    }
    if (command.collapsed !== undefined) {
      if (command.collapsed) {
        next.collapsed = true
      } else {
        delete next.collapsed
      }
    }
    return { ...tab, cluster: next }
  })
  return applied(
    withWorkspace(model, command.workspace, normalizeTabClustersInWorkspace({ ...workspace, tabs }))
  )
}

export function moveTabCluster(
  model: WorkspaceLayoutModel,
  command: CommandOf<'moveTabCluster'>,
  context: LayoutContext
): Applied {
  const workspace = model.workspaces[command.workspace]!
  const group = workspace.groups.find((entry) => entry.id === command.groupId)
  if (!group) {
    return refuse('group_not_found')
  }
  const memberIds = tabClusterMemberIds(group.tabOrder, workspace.tabs, command.clusterId)
  if (memberIds.length === 0) {
    return refuse('invalid_params')
  }
  const members = new Set(memberIds)
  const remaining = group.tabOrder.filter((tabId) => !members.has(tabId))
  const index = canonicalTabGap(remaining, workspace.tabs, command.index, context.visibility)
  const tabOrder = [
    ...remaining.slice(0, Math.max(0, Math.min(index, remaining.length))),
    ...memberIds,
    ...remaining.slice(Math.max(0, Math.min(index, remaining.length)))
  ]
  const groups = workspace.groups.map((entry) =>
    entry.id === group.id ? { ...entry, tabOrder } : entry
  )
  return applied(
    withWorkspace(
      model,
      command.workspace,
      normalizeTabClustersInWorkspace({ ...workspace, groups })
    )
  )
}
