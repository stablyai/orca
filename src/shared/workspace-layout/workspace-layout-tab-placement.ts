import type { NewGroupSplit, TabMoveStep } from './workspace-layout-command-types'

export type PanelTransferMove = { moves: TabMoveStep[] } & (
  | { toGroupId: string; foldEditors?: true }
  | { besideGroupId: string }
)

/** A desktop rejoin must move the rest of the selection in the same write as the folds. */
export type PanelTransfer = {
  folds: readonly { tabId: string; keepId: string; key: string }[]
  moves: readonly PanelTransferMove[]
}

/** Where a window put a content tab it drew. */
export type DrawnTabPlacement = {
  groupId?: string
  /** Placement in the group: after this tab, else at this index, else at its end. */
  afterTabId?: string
  index?: number
  /** When the window drew the tab, so a later save of it matches main's copy. */
  createdAt?: number
  split?: NewGroupSplit
}
