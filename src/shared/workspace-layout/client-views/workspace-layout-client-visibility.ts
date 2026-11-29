import type { TabGroupLayoutNode } from '../tab-groups/tab-types'
import type { LayoutGroup, LayoutTab, WorkspaceLayout } from '../workspace-layout-model'

export type LayoutClientVisibility = {
  (tab: Pick<LayoutTab, 'kind'>): boolean
  /** The caller's client view: another view's empty landing group is hidden from it. */
  viewer?: string
}

export const withoutGitGraph: LayoutClientVisibility = (tab) => tab.kind !== 'git-graph'

/** What a client draws: tabs per `readsGitGraph`, and only its own empty landing groups. */
export function clientLayoutVisibility(
  readsGitGraph: boolean,
  viewer: string | undefined
): LayoutClientVisibility {
  const visible: LayoutClientVisibility = readsGitGraph ? () => true : (tab) => withoutGitGraph(tab)
  visible.viewer = viewer
  return visible
}

/** An empty group made by another client view stays out of this one's until its first tab. */
export function showsLandingGroup(
  group: Pick<LayoutGroup, 'landingFor'>,
  viewer: string | undefined
): boolean {
  return !group.landingFor || group.landingFor === viewer
}

export function visibleLayoutGroups(workspace: WorkspaceLayout, visible: LayoutClientVisibility) {
  const ids = new Set(workspace.tabs.filter(visible).map((tab) => tab.id))
  return workspace.groups.filter((group) =>
    group.tabOrder.length
      ? group.tabOrder.some((id) => ids.has(id))
      : showsLandingGroup(group, visible.viewer)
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
  const ids = new Set(tabs.filter(visible).map((tab) => tab.id))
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
  return {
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
}
