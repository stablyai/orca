import { evenSplitRatio } from '../tab-groups/tab-group-balance'
import type { TabGroupLayoutNode } from '../tab-groups/tab-types'
import { SPLIT_RATIO_TOLERANCE } from '../terminal-topology/terminal-pane-tree'
import type { LayoutTab, WorkspaceLayout, WorkspaceLayoutModel } from '../workspace-layout-model'
import type {
  LayoutCommand,
  LayoutCommandResult,
  LayoutRefusalCode
} from '../workspace-layout-command-types'

/** What a client that sees part of a layout draws. `group` is set for a window that holds some groups of
 * a workspace: it hides that workspace's other groups, even empty ones a tab predicate cannot. */
export type LayoutClientVisibility = {
  readonly tab: (tab: Pick<LayoutTab, 'id' | 'kind'>) => boolean
  readonly group?: (groupId: string) => boolean
  /** Recheck ownership inside the serialized write, after transfer waits. */
  readonly resolve?: (model: WorkspaceLayoutModel) => LayoutClientVisibility | undefined
  readonly validate?: (
    command: LayoutCommand,
    result?: LayoutCommandResult
  ) => LayoutRefusalCode | undefined
}

export const withoutGitGraph: LayoutClientVisibility = { tab: (tab) => tab.kind !== 'git-graph' }

/** A window's share of `workspace`: these groups and their tabs; other workspaces stay whole. */
export function layoutGroupsVisibility(
  workspace: Pick<WorkspaceLayout, 'groups'>,
  shownGroupIds: ReadonlySet<string>
): LayoutClientVisibility {
  const hiddenGroups = new Set<string>()
  const hiddenTabs = new Set<string>()
  for (const group of workspace.groups) {
    if (!shownGroupIds.has(group.id)) {
      hiddenGroups.add(group.id)
      for (const id of group.tabOrder) {
        hiddenTabs.add(id)
      }
    }
  }
  return { tab: (tab) => !hiddenTabs.has(tab.id), group: (id) => !hiddenGroups.has(id) }
}

export function visibleLayoutGroups(workspace: WorkspaceLayout, visible: LayoutClientVisibility) {
  const ids = new Set(workspace.tabs.filter(visible.tab).map((tab) => tab.id))
  return workspace.groups.filter(
    (group) =>
      (!visible.group || visible.group(group.id)) &&
      (!group.tabOrder.length || group.tabOrder.some((id) => ids.has(id)))
  )
}

/** Whether the client sees every tab and group of `workspace`, so its commands need no translation. */
export function seesWholeWorkspace(
  workspace: WorkspaceLayout,
  visible: LayoutClientVisibility
): boolean {
  return (
    workspace.tabs.every(visible.tab) &&
    (!visible.group || workspace.groups.every((group) => visible.group!(group.id)))
  )
}

/** A visible gap is before its next visible neighbor, or at the canonical end. */
export function canonicalTabGap(
  order: readonly string[],
  tabs: readonly LayoutTab[],
  index: number,
  visible?: LayoutClientVisibility,
  replacingTabId?: string
): number {
  if (!visible) {
    return Math.max(0, Math.min(index, order.length))
  }
  const ids = new Set(tabs.filter(visible.tab).map((tab) => tab.id))
  const shown = order.filter((id) => id !== replacingTabId && ids.has(id))
  const next = shown[Math.max(0, Math.min(index, shown.length))]
  return next === undefined ? order.length : order.indexOf(next)
}

export function visibleGroupTree(
  node: TabGroupLayoutNode | undefined,
  groups: ReadonlySet<string>,
  paths?: Map<string, string>,
  fullPath = '',
  path = ''
): TabGroupLayoutNode | undefined {
  if (!node) {
    return undefined
  }
  if (node.type === 'leaf') {
    return groups.has(node.groupId) ? node : undefined
  }
  const join = (base: string, side: string) => (base ? `${base}.${side}` : side)
  const has = (child: TabGroupLayoutNode): boolean =>
    child.type === 'leaf' ? groups.has(child.groupId) : has(child.first) || has(child.second)
  const firstVisible = has(node.first)
  const secondVisible = has(node.second)
  if (!firstVisible) {
    return visibleGroupTree(node.second, groups, paths, join(fullPath, 'second'), path)
  }
  if (!secondVisible) {
    return visibleGroupTree(node.first, groups, paths, join(fullPath, 'first'), path)
  }
  paths?.set(path, fullPath)
  const shown = {
    ...node,
    first: visibleGroupTree(
      node.first,
      groups,
      paths,
      join(fullPath, 'first'),
      join(path, 'first')
    )!,
    second: visibleGroupTree(
      node.second,
      groups,
      paths,
      join(fullPath, 'second'),
      join(path, 'second')
    )!
  }
  // An even split stays even among the groups this client draws.
  return Math.abs((node.ratio ?? 0.5) - evenSplitRatio(node)) <= SPLIT_RATIO_TOLERANCE
    ? { ...shown, ratio: evenSplitRatio(shown) }
    : shown
}
