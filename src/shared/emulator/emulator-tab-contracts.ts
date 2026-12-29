export type EmulatorTabRow = {
  tabId: string
  worktreeId: string
  title: string
  pinned?: true
  /** The device the workspace has attached; absent once its session ended. */
  deviceUdid?: string
}

/** A new emulator tab's own split; without `besideGroupId`, beside the workspace's active group. */
export type EmulatorTabSplit = { direction: 'right' | 'down'; besideGroupId?: string }
