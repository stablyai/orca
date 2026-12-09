// Legacy order precedence: owning group tab order, tab-bar sortOrder, row sortOrder, then creation time. Do not merge disagreeing orders.

import type { TabGroup, TabGroupLayoutNode } from '../tab-groups/tab-types'
import type { LayoutGroup } from '../workspace-layout-model'
import { floatingGroupIdOf } from '../../floating-tab-group'
import { pruneGroupLayout } from '../../workspace-session/workspace-session-terminal-tab-close'
import { holdsGroup, moveGroupLeafBeside } from '../tab-groups/tab-group-layout-tree'
import { rootGroupSeed } from './workspace-layout-minted-ids'
import { resolveTabGroupOwners } from '../tab-groups/tab-group-owners'

export type OrderCandidate = {
  id: string
  /** The group the tab-bar entry names, if any. */
  groupId?: string
  tabBarSortOrder?: number
  rowSortOrder?: number
  createdAt: number
}

function compareUnplaced(left: OrderCandidate, right: OrderCandidate): number {
  const leftOrder = left.tabBarSortOrder ?? left.rowSortOrder ?? Number.POSITIVE_INFINITY
  const rightOrder = right.tabBarSortOrder ?? right.rowSortOrder ?? Number.POSITIVE_INFINITY
  return leftOrder - rightOrder || left.createdAt - right.createdAt
}

export function resolveGroupOrder(args: {
  storedGroups: readonly TabGroup[]
  candidates: readonly OrderCandidate[]
  workspaceKey: string
  mintId: (seed: string) => string
}): LayoutGroup[] {
  const owners = resolveTabGroupOwners(args.candidates, args.storedGroups)
  const placed = new Set<string>()
  const groups: LayoutGroup[] = []
  const firstGroup = new Map<string | undefined, LayoutGroup>()
  for (const stored of args.storedGroups) {
    if (firstGroup.has(stored.id)) {
      continue
    }
    const tabOrder: string[] = []
    for (const tabId of stored.tabOrder) {
      if (owners.get(tabId) === stored.id && !placed.has(tabId)) {
        placed.add(tabId)
        tabOrder.push(tabId)
      }
    }
    // One floating group per workspace: a later duplicate loads as a main group.
    const floating = stored.floating === true && !groups.some((entry) => entry.floating)
    const group: LayoutGroup = { id: stored.id, tabOrder, ...(floating ? { floating } : {}) }
    groups.push(group)
    firstGroup.set(stored.id, group)
  }
  const unplaced = args.candidates.filter((candidate) => !placed.has(candidate.id))
  for (const candidate of [...unplaced].sort(compareUnplaced)) {
    // A tab with no owner never joins the floating group: it gets a main group of its own.
    let group = firstGroup.get(candidate.groupId) ?? groups.find((entry) => !entry.floating)
    if (!group) {
      group = { id: args.mintId(rootGroupSeed(args.workspaceKey)), tabOrder: [] }
      groups.push(group)
      firstGroup.set(group.id, group)
    }
    group.tabOrder.push(candidate.id)
  }
  return groups.filter((group) => group.tabOrder.length > 0)
}

/** The stored group tree, pruned to `groups`, with a main group minted for ownerless tabs placed beside the panel. */
export function resolveGroupLayout(
  stored: TabGroupLayoutNode | undefined,
  groups: readonly LayoutGroup[]
): TabGroupLayoutNode | undefined {
  const layout = pruneGroupLayout(stored, new Set(groups.map((group) => group.id)))
  const floatingId = floatingGroupIdOf(groups)
  const root: TabGroupLayoutNode | undefined =
    layout ?? (floatingId ? { type: 'leaf', groupId: floatingId } : undefined)
  if (!root || !floatingId || !holdsGroup(root, floatingId)) {
    return layout
  }
  const unplaced = groups.find((group) => !holdsGroup(root, group.id))
  return unplaced ? moveGroupLeafBeside(root, unplaced.id, floatingId, 'left') : layout
}
