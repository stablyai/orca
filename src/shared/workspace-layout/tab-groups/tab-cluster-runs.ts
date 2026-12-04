import { sameTabCluster, type TabCluster } from './tab-cluster'
import { TAB_CLUSTER_COLORS } from './tab-colors'
import type { WorkspaceLayout } from '../workspace-layout-model'

/** What run helpers need from a tab, shared by tab-bar `Tab` and layout tabs. */
export type ClusterTab = {
  id: string
  isPinned?: boolean
  cluster?: TabCluster
}

export type TabClusterRun = {
  cluster: TabCluster
  tabIds: string[]
}

/** Pinned tabs never belong to a cluster, whatever stale metadata they carry. */
export function tabClusterOf(tab: ClusterTab | undefined): TabCluster | undefined {
  return tab?.isPinned ? undefined : tab?.cluster
}

export function withoutTabCluster<T extends ClusterTab>(tab: T): T {
  if (tab.cluster === undefined) {
    return tab
  }
  const next = { ...tab }
  delete next.cluster
  return next
}

/** Contiguous runs of tabs whose cluster metadata is identical. */
export function tabClusterRuns(
  order: readonly string[],
  tabs: readonly ClusterTab[]
): TabClusterRun[] {
  const tabById = new Map(tabs.map((tab) => [tab.id, tab]))
  const runs: TabClusterRun[] = []
  let current: TabClusterRun | undefined
  for (const tabId of order) {
    const cluster = tabClusterOf(tabById.get(tabId))
    if (!cluster) {
      current = undefined
      continue
    }
    if (current && sameTabCluster(current.cluster, cluster)) {
      current.tabIds.push(tabId)
    } else {
      current = { cluster, tabIds: [tabId] }
      runs.push(current)
    }
  }
  return runs
}

export function tabClusterMemberIds(
  order: readonly string[],
  tabs: readonly ClusterTab[],
  clusterId: string
): string[] {
  const tabById = new Map(tabs.map((tab) => [tab.id, tab]))
  return order.filter((tabId) => tabClusterOf(tabById.get(tabId))?.id === clusterId)
}

/** The last tab of the contiguous run containing `tabId`, for placing a new tab outside a group. */
export function tabClusterRunEndId(
  order: readonly string[],
  tabs: readonly ClusterTab[],
  tabId: string
): string | undefined {
  const tabById = new Map(tabs.map((tab) => [tab.id, tab]))
  const clusterId = tabClusterOf(tabById.get(tabId))?.id
  if (clusterId === undefined) {
    return undefined
  }
  const index = order.indexOf(tabId)
  if (index === -1) {
    return undefined
  }
  let end = index
  while (end + 1 < order.length && tabClusterOf(tabById.get(order[end + 1]!))?.id === clusterId) {
    end++
  }
  return order[end]
}

/** Place a joining tab immediately after the run's last member; a new cluster leaves it in place. */
export function orderTabIntoClusterRun(
  order: readonly string[],
  tabs: readonly ClusterTab[],
  tabId: string,
  clusterId: string
): string[] {
  const tabById = new Map(tabs.map((tab) => [tab.id, tab]))
  const remaining = order.filter((id) => id !== tabId)
  const lastMemberId = remaining.findLast((id) => tabClusterOf(tabById.get(id))?.id === clusterId)
  if (lastMemberId === undefined) {
    return [...order]
  }
  const at = remaining.indexOf(lastMemberId) + 1
  const next = [...remaining]
  next.splice(at, 0, tabId)
  return next
}

/**
 * Repair membership after an order change: pinned tabs lose clusters, a moved tab joins the run
 * it lands between or leaves the one it left, and a cluster keeps only its first contiguous run.
 */
export function normalizeTabClusterRuns<T extends ClusterTab>(
  order: readonly string[],
  tabs: readonly T[],
  movedTabId?: string
): { tabs: T[]; changed: boolean } {
  const tabById = new Map(tabs.map((tab) => [tab.id, tab]))
  const canonical = new Map<string, TabCluster>()
  const preferred = movedTabId ? tabClusterOf(tabById.get(movedTabId)) : undefined
  if (preferred) {
    canonical.set(preferred.id, preferred)
  }
  for (const tabId of order) {
    const cluster = tabClusterOf(tabById.get(tabId))
    if (cluster && !canonical.has(cluster.id)) {
      canonical.set(cluster.id, cluster)
    }
  }
  for (const tab of tabs) {
    const cluster = tabClusterOf(tab)
    if (cluster && !canonical.has(cluster.id)) {
      canonical.set(cluster.id, cluster)
    }
  }

  let changed = false
  const working = new Map<string, T>()
  for (const tab of tabs) {
    let next = tab
    if (tab.isPinned) {
      if (tab.cluster !== undefined) {
        next = withoutTabCluster(tab)
        changed = true
      }
    } else if (tab.cluster) {
      const source = canonical.get(tab.cluster.id)
      if (source === undefined || sameTabCluster(tab.cluster, source)) {
        if (source === undefined) {
          next = withoutTabCluster(tab)
          changed = true
        }
      } else {
        next = { ...tab, cluster: source }
        changed = true
      }
    }
    working.set(tab.id, next)
  }

  if (movedTabId !== undefined) {
    const index = order.indexOf(movedTabId)
    const moved = working.get(movedTabId)
    if (index !== -1 && moved) {
      const movedCluster = tabClusterOf(moved)
      const before = index > 0 ? tabClusterOf(working.get(order[index - 1]!)) : undefined
      const after =
        index + 1 < order.length ? tabClusterOf(working.get(order[index + 1]!)) : undefined
      if (before && after && before.id === after.id) {
        if (movedCluster?.id !== before.id) {
          const source = canonical.get(before.id)
          if (source) {
            working.set(movedTabId, { ...withoutTabCluster(moved), cluster: source })
            changed = true
          }
        }
      } else if (movedCluster && before?.id !== movedCluster.id && after?.id !== movedCluster.id) {
        working.set(movedTabId, withoutTabCluster(moved))
        changed = true
      }
    }
  }

  let currentClusterId: string | null = null
  const closedClusterIds = new Set<string>()
  for (const tabId of order) {
    const tab = working.get(tabId)
    if (!tab) {
      continue
    }
    const cluster = tabClusterOf(tab)
    if (!cluster) {
      if (currentClusterId !== null) {
        closedClusterIds.add(currentClusterId)
        currentClusterId = null
      }
      continue
    }
    if (cluster.id === currentClusterId) {
      continue
    }
    if (closedClusterIds.has(cluster.id)) {
      working.set(tabId, withoutTabCluster(tab))
      changed = true
      continue
    }
    if (currentClusterId !== null) {
      closedClusterIds.add(currentClusterId)
    }
    currentClusterId = cluster.id
  }

  if (!changed) {
    return { tabs: [...tabs], changed: false }
  }
  return {
    tabs: tabs.map((tab) => working.get(tab.id) ?? tab),
    changed: true
  }
}

/** Repair every split pane after a membership change: pinned tabs lose clusters, members stay contiguous. */
export function normalizedTabClusterLayout<T extends ClusterTab>(
  tabs: readonly T[],
  orders: readonly (readonly string[])[],
  preferredTabId?: string
): { tabs: T[]; orders: string[][] } {
  let nextTabs = [...tabs]
  const seenClusterIds = new Set<string>()
  for (const order of orders) {
    const normalized = normalizeTabClusterRuns(order, nextTabs, preferredTabId)
    nextTabs = normalized.tabs
    const memberIds = new Set(order)
    const groupClusterIds = new Set<string>()
    nextTabs = nextTabs.map((tab) => {
      const cluster = tabClusterOf(tab)
      if (!cluster || !memberIds.has(tab.id)) {
        return tab
      }
      if (seenClusterIds.has(cluster.id)) {
        return withoutTabCluster(tab)
      }
      groupClusterIds.add(cluster.id)
      return tab
    })
    for (const clusterId of groupClusterIds) {
      seenClusterIds.add(clusterId)
    }
  }
  return { tabs: nextTabs, orders: orders.map((order) => [...order]) }
}

/** Repair every group after a membership change: pinned tabs lose clusters, members stay contiguous, metadata agrees. */
export function normalizeTabClustersInWorkspace(
  workspace: WorkspaceLayout,
  preferredTabId?: string
): WorkspaceLayout {
  const { tabs, orders } = normalizedTabClusterLayout(
    workspace.tabs,
    workspace.groups.map((group) => group.tabOrder),
    preferredTabId
  )
  const groups = workspace.groups.map((group, index) => {
    const order = orders[index]!
    const sameOrder =
      group.tabOrder.length === order.length &&
      group.tabOrder.every((id, position) => id === order[position])
    return sameOrder ? group : { ...group, tabOrder: order }
  })
  const tabsUnchanged =
    tabs.length === workspace.tabs.length &&
    tabs.every((tab, index) => tab === workspace.tabs[index])
  const groupsUnchanged = groups.every((group, index) => group === workspace.groups[index])
  return tabsUnchanged && groupsUnchanged ? workspace : { ...workspace, tabs, groups }
}

export function nextTabClusterName(
  runs: readonly Pick<TabClusterRun, 'cluster'>[],
  nameForIndex: (index: number) => string = (index) => `Group ${index}`
): string {
  const used = new Set(runs.map((run) => run.cluster.name))
  for (let index = 1; ; index++) {
    const name = nameForIndex(index)
    if (!used.has(name)) {
      return name
    }
  }
}

export function nextTabClusterColor(runs: readonly Pick<TabClusterRun, 'cluster'>[]): string {
  const used = new Set(runs.map((run) => run.cluster.color))
  return (
    TAB_CLUSTER_COLORS.find((color) => !used.has(color)) ??
    TAB_CLUSTER_COLORS[runs.length % TAB_CLUSTER_COLORS.length]!
  )
}
