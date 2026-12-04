import type { TabCluster } from './tab-groups/tab-cluster'

type On = { workspace: string }

/** Group commands shared by the window and main; a member tab's id names its split partition. */
export type TabClusterCommand =
  /** Joins the tab to a cluster; null ungroups it. Joining an existing id reuses that cluster's metadata. */
  | (On & { type: 'setTabCluster'; tabId: string; cluster: TabCluster | null })
  | (On & {
      type: 'updateTabCluster'
      tabId: string
      groupId: string
      clusterId: string
      name?: string
      color?: string
      collapsed?: boolean
    })
  /** Moves the whole run to a gap in its group, counted without the run. */
  | (On & {
      type: 'moveTabCluster'
      tabId: string
      groupId: string
      clusterId: string
      index: number
    })
